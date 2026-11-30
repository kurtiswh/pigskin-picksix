-- =============================================================================
-- 266_season_closeout.sql
--
-- Closing out a season.
--
-- Until now the end of a season was nothing in particular. The site kept
-- working out the winners live from the leaderboards, nothing recorded that the
-- results had stopped moving, and the only seasons with stored winners
-- (2006-2025) were loaded by hand. This adds the pieces a closeout needs:
--
--   1. season_settings: the last week of each season, set by an admin. It was a
--      constant in the client (13 for 2026), which the database could not read
--      and an admin could not change.
--   2. season_results(): who won what, by the tiebreaks the Rules page
--      publishes. One answer for the closeout screen, the stored winners and the
--      recap.
--   3. Three states, in order:
--        in progress
--        final, pending payout   the results are final and players may appeal
--        paid out                the commissioner has paid; this is official
--   4. A season recap: one snapshot row per paid player plus one league row,
--      built from the same leaderboards the site shows, so the recap page and
--      the recap email cannot disagree with each other or drift afterwards.
--
-- Everything here is additive. Nothing changes for a season until an admin
-- presses a button, and no email is queued by anything in this file.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Per-season settings and closeout state
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.season_settings (
  season            integer PRIMARY KEY,
  last_week         integer NOT NULL CHECK (last_week BETWEEN 1 AND 20),
  finalized_at      timestamptz,
  finalized_by      uuid REFERENCES public.users(id) ON DELETE SET NULL,
  appeals_close_on  date,
  paid_out_at       timestamptz,
  paid_out_by       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT season_paid_out_needs_final CHECK (paid_out_at IS NULL OR finalized_at IS NOT NULL)
);

COMMENT ON TABLE public.season_settings IS
  'One row per season: its last week and where it stands (in progress, final pending payout, paid out). Written only by the season_* functions.';

ALTER TABLE public.season_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can read season settings" ON public.season_settings;
CREATE POLICY "Anyone can read season settings" ON public.season_settings
  FOR SELECT USING (true);

GRANT SELECT ON public.season_settings TO anon, authenticated;

-- 2026 plays 13 weeks (Sept 5 to Nov 28). This is the value the client has
-- carried as REGULAR_SEASON_WEEKS all season.
INSERT INTO public.season_settings (season, last_week) VALUES (2026, 13)
ON CONFLICT (season) DO NOTHING;

-- The recap: league-wide results and the commissioner's note.
CREATE TABLE IF NOT EXISTS public.season_recaps (
  season           integer PRIMARY KEY,
  league           jsonb NOT NULL DEFAULT '{}'::jsonb,
  note             text,
  built_at         timestamptz,
  published_at     timestamptz,
  email_queued_at  timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.season_recaps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Published recaps are public, drafts are admin only" ON public.season_recaps;
CREATE POLICY "Published recaps are public, drafts are admin only" ON public.season_recaps
  FOR SELECT USING (published_at IS NOT NULL OR public.is_current_user_admin());

GRANT SELECT ON public.season_recaps TO anon, authenticated;

-- The recap: one row per paid player.
CREATE TABLE IF NOT EXISTS public.season_recap_players (
  season    integer NOT NULL,
  user_id   uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  summary   jsonb NOT NULL,
  built_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season, user_id)
);

ALTER TABLE public.season_recap_players ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Players read their own published recap" ON public.season_recap_players;
CREATE POLICY "Players read their own published recap" ON public.season_recap_players
  FOR SELECT USING (
    public.is_current_user_admin()
    OR (
      public.is_current_user(user_id)
      AND EXISTS (
        SELECT 1 FROM public.season_recaps r
        WHERE r.season = season_recap_players.season AND r.published_at IS NOT NULL
      )
    )
  );

GRANT SELECT ON public.season_recap_players TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Small helpers
-- -----------------------------------------------------------------------------

-- The last week of a season. A season nobody has configured falls back to the
-- length its rules were written for, never to "the latest week with games",
-- which mid-season would make every week look like the last one.
CREATE OR REPLACE FUNCTION public.season_last_week(p_season integer)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT s.last_week FROM public.season_settings s WHERE s.season = p_season),
    CASE WHEN p_season >= 2026 THEN 13 ELSE 14 END
  );
$function$;

CREATE OR REPLACE FUNCTION public.season_state(p_season integer)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN s.paid_out_at  IS NOT NULL THEN 'paid_out'
    WHEN s.finalized_at IS NOT NULL THEN 'final_pending_payout'
    ELSE 'in_progress'
  END
  FROM (SELECT 1) one
  LEFT JOIN public.season_settings s ON s.season = p_season;
$function$;

CREATE OR REPLACE FUNCTION public.ordinal_label(n integer)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $function$
  SELECT n::text || CASE
    WHEN n % 100 IN (11, 12, 13) THEN 'th'
    WHEN n % 10 = 1 THEN 'st'
    WHEN n % 10 = 2 THEN 'nd'
    WHEN n % 10 = 3 THEN 'rd'
    ELSE 'th'
  END;
$function$;

GRANT EXECUTE ON FUNCTION public.season_last_week(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.season_state(integer) TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Setting the last week
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_season_last_week(p_season integer, p_last_week integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_final   timestamptz;
  v_played  integer;
BEGIN
  PERFORM public.assert_admin_or_server();

  IF p_last_week IS NULL OR p_last_week < 1 OR p_last_week > 20 THEN
    RAISE EXCEPTION 'The last week has to be between 1 and 20.';
  END IF;

  SELECT finalized_at INTO v_final FROM public.season_settings WHERE season = p_season;
  IF v_final IS NOT NULL THEN
    RAISE EXCEPTION 'The % season is already final. Reopen its results before changing the last week.', p_season;
  END IF;

  -- Ending the season before a week that is already on the board would leave
  -- that week's picks out of every season result.
  SELECT max(week) INTO v_played
  FROM public.week_settings WHERE season = p_season AND games_selected;
  IF v_played IS NOT NULL AND p_last_week < v_played THEN
    RAISE EXCEPTION 'Week % already has games selected, so the season cannot end at Week %.', v_played, p_last_week;
  END IF;

  INSERT INTO public.season_settings (season, last_week)
  VALUES (p_season, p_last_week)
  ON CONFLICT (season) DO UPDATE SET last_week = EXCLUDED.last_week, updated_at = now();

  RETURN (SELECT to_jsonb(s) FROM public.season_settings s WHERE s.season = p_season);
END;
$function$;

-- -----------------------------------------------------------------------------
-- 4. Who won what
--
-- Tiebreaks, from the Rules page:
--   Season points   (1) best overall record  (2) best Lock record
--   Lock award      most total points
--   Weekly winner   (1) best record for the week  (2) hit their Lock  (3) split
--   Best Finish     (1) best record  (2) best Lock record over those weeks
--                   (best_finish_leaderboard already ranks this way)
--
-- "notes" lists every tie that touched a prize and how it came out. A note
-- marked unbroken is one the published tiebreaks do not settle; the order shown
-- for those players is alphabetical and is the commissioner's to decide.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.season_results(p_season integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_last      integer := public.season_last_week(p_season);
  -- Fifteen point places pay from 2026 on, ten before (PAYOUT_2026 / PAYOUT_LEGACY).
  v_places    integer := CASE WHEN p_season >= 2026 THEN 15 ELSE 10 END;
  v_entrants  integer;
  v_points    jsonb;
  v_lock      jsonb;
  v_best      jsonb;
  v_weekly    jsonb;
  v_bracket   jsonb;
  v_notes     jsonb := '[]'::jsonb;
  v_add       jsonb;
BEGIN
  PERFORM public.assert_admin_or_server();

  -- Season points ------------------------------------------------------------
  WITH lb AS (
    SELECT s.user_id, s.display_name, s.total_points, s.total_wins, s.total_losses, s.total_pushes,
           s.lock_wins, s.lock_losses, s.lock_pushes, s.season_rank,
           (s.lock_wins + s.lock_pushes * 0.5)::numeric AS lock_units
    FROM public.season_leaderboard s
    WHERE s.season = p_season
  ), ordered AS (
    SELECT lb.*,
           row_number() OVER (ORDER BY total_points DESC, total_wins DESC, total_losses ASC,
                                       lock_units DESC, lock_wins DESC, display_name) AS place,
           count(*) OVER (PARTITION BY total_points) AS level_points,
           count(*) OVER (PARTITION BY total_points, total_wins, total_losses, lock_units, lock_wins) AS level_all
    FROM lb
  ), ties AS (
    SELECT total_points, min(place) AS first_place, bool_or(level_all > 1) AS unbroken,
           string_agg(format('%s (%s-%s-%s, Lock %s-%s-%s)', display_name,
                             total_wins, total_losses, total_pushes, lock_wins, lock_losses, lock_pushes),
                      ', ' ORDER BY place) AS who
    FROM ordered
    WHERE level_points > 1
    GROUP BY total_points
    HAVING min(place) <= v_places
  )
  SELECT
    (SELECT count(*) FROM lb),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'place', place,
              'user_id', user_id,
              'display_name', display_name,
              'points', total_points,
              'record', format('%s-%s-%s', total_wins, total_losses, total_pushes),
              'lock_record', format('%s-%s-%s', lock_wins, lock_losses, lock_pushes),
              'leaderboard_rank', season_rank
            ) ORDER BY place), '[]'::jsonb)
     FROM ordered WHERE place <= v_places),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'kind', 'points',
              'unbroken', unbroken,
              'text', format('Level on %s points from %s place: %s. %s',
                             to_char(total_points, 'FM999,999'), public.ordinal_label(first_place::int), who,
                             CASE WHEN unbroken
                               THEN 'The tiebreakers (best record, then best Lock record) do not separate all of them. Those still level are listed alphabetically and need your decision.'
                               ELSE 'Listed in the order the tiebreakers give: best record, then best Lock record.'
                             END)
            ) ORDER BY first_place), '[]'::jsonb)
     FROM ties)
  INTO v_entrants, v_points, v_add;
  v_notes := v_notes || v_add;

  -- Lock of the Week award -----------------------------------------------------
  WITH lb AS (
    SELECT s.user_id, s.display_name, s.total_points, s.lock_wins, s.lock_losses, s.lock_pushes,
           (s.lock_wins + s.lock_pushes * 0.5)::numeric AS lock_units
    FROM public.season_leaderboard s
    WHERE s.season = p_season AND (s.lock_wins + s.lock_losses + s.lock_pushes) > 0
  ), ordered AS (
    SELECT lb.*,
           row_number() OVER (ORDER BY lock_units DESC, total_points DESC, display_name) AS place,
           count(*) OVER (PARTITION BY lock_units) AS level_units,
           count(*) OVER (PARTITION BY lock_units, total_points) AS level_all
    FROM lb
  ), ties AS (
    SELECT lock_units, min(place) AS first_place, bool_or(level_all > 1) AS unbroken,
           string_agg(format('%s (%s-%s-%s, %s points)', display_name, lock_wins, lock_losses, lock_pushes,
                             to_char(total_points, 'FM999,999')), ', ' ORDER BY place) AS who
    FROM ordered
    WHERE level_units > 1
    GROUP BY lock_units
    HAVING min(place) <= 2
  )
  SELECT
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'place', place,
              'user_id', user_id,
              'display_name', display_name,
              'units', lock_units,
              'record', format('%s-%s-%s', lock_wins, lock_losses, lock_pushes),
              'points', total_points
            ) ORDER BY place), '[]'::jsonb)
     FROM ordered WHERE place <= 2),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'kind', 'lock',
              'unbroken', unbroken,
              'text', format('Level on Lock record from %s place: %s. %s',
                             public.ordinal_label(first_place::int), who,
                             CASE WHEN unbroken
                               THEN 'They have the same season points too, so the tiebreaker does not separate them. They are listed alphabetically and need your decision.'
                               ELSE 'Listed by most season points, which is the tiebreaker.'
                             END)
            ) ORDER BY first_place), '[]'::jsonb)
     FROM ties)
  INTO v_lock, v_add;
  v_notes := v_notes || v_add;

  -- Best Finish ----------------------------------------------------------------
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', b.user_id,
           'display_name', b.display_name,
           'points', b.total_points,
           'record', b.record,
           'lock_record', b.lock_record
         ) ORDER BY b.display_name), '[]'::jsonb)
  INTO v_best
  FROM public.best_finish_leaderboard b
  WHERE b.season = p_season AND b.rank = 1;

  IF jsonb_array_length(v_best) > 1 THEN
    v_notes := v_notes || jsonb_build_array(jsonb_build_object(
      'kind', 'best_finish', 'unbroken', true,
      'text', 'More than one player finished level for Best Finish after both tiebreakers. They need your decision.'));
  END IF;

  -- Weekly winners -------------------------------------------------------------
  WITH w AS (
    SELECT wl.user_id, wl.display_name, wl.week, wl.total_points, wl.wins, wl.losses, wl.pushes, wl.lock_wins
    FROM public.weekly_leaderboard wl
    WHERE wl.season = p_season AND wl.week <= v_last
  ), top AS (
    SELECT w.*, count(*) OVER (PARTITION BY w.week) AS level_points
    FROM w
    JOIN (SELECT week, max(total_points) AS mx FROM w GROUP BY week) m ON m.week = w.week
    WHERE w.total_points = m.mx AND m.mx > 0
  ), by_record AS (
    SELECT top.*, rank() OVER (PARTITION BY week ORDER BY wins DESC, losses ASC) AS r1 FROM top
  ), by_lock AS (
    SELECT by_record.*, rank() OVER (PARTITION BY week ORDER BY lock_wins DESC) AS r2
    FROM by_record WHERE r1 = 1
  ), winners AS (
    SELECT by_lock.*, count(*) OVER (PARTITION BY week) AS shared FROM by_lock WHERE r2 = 1
  )
  SELECT
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'week', gs.week,
              'published', COALESCE(ws.leaderboard_complete, false),
              'winners', COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                         'user_id', x.user_id,
                         'display_name', x.display_name,
                         'points', x.total_points,
                         'record', format('%s-%s-%s', x.wins, x.losses, x.pushes)
                       ) ORDER BY x.display_name)
                FROM winners x WHERE x.week = gs.week), '[]'::jsonb)
            ) ORDER BY gs.week), '[]'::jsonb)
     FROM generate_series(1, v_last) AS gs(week)
     LEFT JOIN public.week_settings ws ON ws.season = p_season AND ws.week = gs.week),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'kind', 'weekly',
              'unbroken', false,
              'text', format('Week %s: %s finished level on %s points. %s',
                             t.week, t.who, to_char(t.pts, 'FM999,999'),
                             CASE WHEN t.shared > 1
                               THEN format('Still level after best record and Lock hit, so the week is split %s ways, as the rules say.', t.shared)
                               ELSE 'Decided by best record for the week, then whoever hit their Lock.'
                             END)
            ) ORDER BY t.week), '[]'::jsonb)
     FROM (
       SELECT top.week, max(top.total_points) AS pts,
              string_agg(top.display_name, ', ' ORDER BY top.display_name) AS who,
              (SELECT max(x.shared) FROM winners x WHERE x.week = top.week) AS shared
       FROM top WHERE top.level_points > 1
       GROUP BY top.week
     ) t)
  INTO v_weekly, v_add;
  v_notes := v_notes || v_add;

  -- Bracket (entered by hand) -----------------------------------------------------
  SELECT jsonb_build_object(
           'winner', (SELECT jsonb_build_object('user_id', u.id, 'display_name', u.display_name)
                      FROM public.users u WHERE u.id = sw.bracket_winner_user_id),
           'second', (SELECT jsonb_build_object('user_id', u.id, 'display_name', u.display_name)
                      FROM public.users u WHERE u.id = sw.bracket_second_user_id))
  INTO v_bracket
  FROM public.season_winners sw
  WHERE sw.season = p_season;

  RETURN jsonb_build_object(
    'season', p_season,
    'last_week', v_last,
    'entrants', v_entrants,
    'point_places', v_places,
    'points', v_points,
    'lock', COALESCE(v_lock, '[]'::jsonb),
    'best_finish', v_best,
    'best_finish_weeks', (SELECT COALESCE(jsonb_agg(ws.week ORDER BY ws.week), '[]'::jsonb)
                          FROM public.week_settings ws
                          WHERE ws.season = p_season AND ws.best_finish_eligible AND ws.week <= v_last),
    'weekly', v_weekly,
    'bracket', COALESCE(v_bracket, jsonb_build_object('winner', NULL, 'second', NULL)),
    'notes', v_notes
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 5. The recap snapshot
--
-- Every number comes from the leaderboard views the site already shows, read
-- once each. Team records come from the same picks those views count: a
-- submitted, visible, not disqualified pick sheet, or an assigned anonymous
-- entry for a week with no such sheet.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.build_season_recap(p_season integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_last      integer := public.season_last_week(p_season);
  v_results   jsonb;
  v_stats     jsonb;
  v_entrants  integer;
  v_avg       numeric;
  v_players   integer;
BEGIN
  PERFORM public.assert_admin_or_server();

  v_results := public.season_results(p_season);

  DROP TABLE IF EXISTS _sr_season, _sr_week, _sr_bf, _sr_picks, _sr_team, _sr_cum;

  CREATE TEMP TABLE _sr_season ON COMMIT DROP AS
    SELECT s.user_id, s.display_name, s.total_picks, s.total_wins, s.total_losses, s.total_pushes,
           s.lock_wins, s.lock_losses, s.lock_pushes, s.total_points, s.season_rank,
           (s.lock_wins + s.lock_pushes * 0.5)::numeric AS lock_units,
           rank() OVER (ORDER BY (s.lock_wins + s.lock_pushes * 0.5) DESC, s.total_points DESC) AS lock_rank
    FROM public.season_leaderboard s
    WHERE s.season = p_season;
  CREATE INDEX ON _sr_season (user_id);

  CREATE TEMP TABLE _sr_week ON COMMIT DROP AS
    SELECT DISTINCT ON (w.user_id, w.week)
           w.user_id, w.week, w.picks_made, w.wins, w.losses, w.pushes,
           w.lock_wins, w.lock_losses, w.lock_pushes, w.total_points, w.weekly_rank
    FROM public.weekly_leaderboard w
    WHERE w.season = p_season AND w.week <= v_last
      AND w.user_id IN (SELECT user_id FROM _sr_season)
    ORDER BY w.user_id, w.week, w.total_points DESC;
  CREATE INDEX ON _sr_week (user_id, week);

  CREATE TEMP TABLE _sr_bf ON COMMIT DROP AS
    SELECT b.user_id, b.rank, b.total_points, b.record, b.lock_record
    FROM public.best_finish_leaderboard b
    WHERE b.season = p_season;
  CREATE INDEX ON _sr_bf (user_id);

  CREATE TEMP TABLE _sr_picks ON COMMIT DROP AS
    SELECT p.user_id, p.week, p.selected_team AS team, p.is_lock,
           p.result::text AS result, COALESCE(p.points_earned, 0) AS points
    FROM public.picks p
    WHERE p.season = p_season AND p.week <= v_last
      AND p.submitted AND p.show_on_leaderboard AND NOT p.disqualified
      AND p.result IS NOT NULL
      AND p.user_id IN (SELECT user_id FROM _sr_season)
    UNION ALL
    SELECT ap.assigned_user_id, ap.week, ap.selected_team, ap.is_lock,
           CASE
             WHEN (ap.selected_team = g.home_team AND (g.home_score::numeric + g.spread) > g.away_score::numeric)
               OR (ap.selected_team = g.away_team AND (g.away_score::numeric - g.spread) > g.home_score::numeric) THEN 'win'
             WHEN abs(g.home_score::numeric + g.spread - g.away_score::numeric) < 0.5 THEN 'push'
             ELSE 'loss'
           END,
           COALESCE(ap.points_earned, 0)
    FROM public.anonymous_picks ap
    JOIN public.games g ON g.id = ap.game_id
    WHERE ap.season = p_season AND ap.week <= v_last
      AND ap.show_on_leaderboard AND NOT ap.disqualified
      AND g.status = 'completed'
      AND ap.assigned_user_id IN (SELECT user_id FROM _sr_season)
      AND NOT EXISTS (
        SELECT 1 FROM public.picks p
        WHERE p.user_id = ap.assigned_user_id AND p.week = ap.week AND p.season = ap.season
          AND p.submitted AND p.show_on_leaderboard);

  CREATE TEMP TABLE _sr_team ON COMMIT DROP AS
    SELECT user_id, team,
           count(*) AS picks,
           count(*) FILTER (WHERE result = 'win')  AS wins,
           count(*) FILTER (WHERE result = 'loss') AS losses,
           count(*) FILTER (WHERE result = 'push') AS pushes,
           sum(points) AS points
    FROM _sr_picks
    GROUP BY user_id, team;
  CREATE INDEX ON _sr_team (user_id);

  -- Where each player stood in the season standings after every week. Ordered
  -- the way season_leaderboard orders (points, then wins, then name), so the
  -- last point on the line is the player's final rank and not a tied one.
  CREATE TEMP TABLE _sr_cum ON COMMIT DROP AS
    WITH weeks AS (SELECT DISTINCT week FROM _sr_week),
    grid AS (SELECT s.user_id, s.display_name, weeks.week FROM _sr_season s CROSS JOIN weeks),
    filled AS (
      SELECT g.user_id, g.display_name, g.week,
             COALESCE(w.total_points, 0) AS pts, COALESCE(w.wins, 0) AS wins
      FROM grid g LEFT JOIN _sr_week w ON w.user_id = g.user_id AND w.week = g.week
    ), cum AS (
      SELECT user_id, display_name, week,
             sum(pts)  OVER (PARTITION BY user_id ORDER BY week) AS cum_pts,
             sum(wins) OVER (PARTITION BY user_id ORDER BY week) AS cum_wins
      FROM filled
    )
    SELECT user_id, week, cum_pts,
           rank() OVER (PARTITION BY week ORDER BY cum_pts DESC, cum_wins DESC, display_name) AS rank_after
    FROM cum;
  CREATE INDEX ON _sr_cum (user_id, week);

  -- Without statistics the planner scans these tables once per player.
  ANALYZE _sr_season; ANALYZE _sr_week; ANALYZE _sr_bf; ANALYZE _sr_team; ANALYZE _sr_cum;

  SELECT count(*), round(avg(total_points)) INTO v_entrants, v_avg FROM _sr_season;

  DELETE FROM public.season_recap_players WHERE season = p_season;

  INSERT INTO public.season_recap_players (season, user_id, summary, built_at)
  SELECT p_season, e.user_id,
    jsonb_build_object(
      'display_name', u.display_name,
      'season', p_season,
      'last_week', v_last,
      'played', s.user_id IS NOT NULL,
      'entrants', v_entrants,
      'rank', s.season_rank,
      'top_pct', CASE WHEN s.user_id IS NOT NULL AND v_entrants > 0
                      THEN GREATEST(1, ceil(100.0 * s.season_rank / v_entrants))::int END,
      'points', s.total_points,
      'wins', s.total_wins, 'losses', s.total_losses, 'pushes', s.total_pushes,
      'win_pct', CASE WHEN (s.total_wins + s.total_losses) > 0
                      THEN round(100.0 * s.total_wins / (s.total_wins + s.total_losses), 1) END,
      'league_avg_points', v_avg,
      'lock', CASE WHEN s.user_id IS NOT NULL THEN jsonb_build_object(
                'wins', s.lock_wins, 'losses', s.lock_losses, 'pushes', s.lock_pushes,
                'units', s.lock_units, 'rank', s.lock_rank) END,
      'weeks_played', COALESCE(wk.weeks_played, 0),
      'perfect_weeks', COALESCE(wk.perfect_weeks, 0),
      'weekly', COALESCE(wk.weekly, '[]'::jsonb),
      'best_week', bw.j,
      'worst_week', ww.j,
      'peak', pk.j,
      'best_finish', bf.j,
      'favorite_team', ft.j,
      'best_team', bt.j,
      'nemesis_team', nt.j,
      'prizes', COALESCE(pr.prizes, '[]'::jsonb)
    ), now()
  FROM (
    SELECT lp.user_id FROM public.leaguesafe_payments lp
    WHERE lp.season = p_season AND lp.status = 'Paid' AND lp.user_id IS NOT NULL
    UNION
    SELECT user_id FROM _sr_season
  ) e
  JOIN public.users u ON u.id = e.user_id
  LEFT JOIN _sr_season s ON s.user_id = e.user_id
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE w.user_id IS NOT NULL) AS weeks_played,
           count(*) FILTER (WHERE w.picks_made >= 6 AND w.wins = w.picks_made) AS perfect_weeks,
           jsonb_agg(jsonb_build_object(
             'week', c.week,
             'played', w.user_id IS NOT NULL,
             'points', COALESCE(w.total_points, 0),
             'rank', w.weekly_rank,
             'record', CASE WHEN w.user_id IS NOT NULL THEN format('%s-%s-%s', w.wins, w.losses, w.pushes) END,
             'season_rank', c.rank_after
           ) ORDER BY c.week) AS weekly
    FROM _sr_cum c
    LEFT JOIN _sr_week w ON w.user_id = c.user_id AND w.week = c.week
    WHERE c.user_id = e.user_id
  ) wk ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('week', w.week, 'points', w.total_points, 'rank', w.weekly_rank,
                              'record', format('%s-%s-%s', w.wins, w.losses, w.pushes)) AS j
    FROM _sr_week w WHERE w.user_id = e.user_id
    ORDER BY w.total_points DESC, w.weekly_rank, w.week LIMIT 1
  ) bw ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('week', w.week, 'points', w.total_points, 'rank', w.weekly_rank,
                              'record', format('%s-%s-%s', w.wins, w.losses, w.pushes)) AS j
    FROM _sr_week w WHERE w.user_id = e.user_id
    ORDER BY w.total_points ASC, w.weekly_rank DESC, w.week LIMIT 1
  ) ww ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('rank', c.rank_after, 'week', c.week) AS j
    FROM _sr_cum c WHERE c.user_id = e.user_id
    ORDER BY c.rank_after, c.week DESC LIMIT 1
  ) pk ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('rank', b.rank, 'points', b.total_points, 'record', b.record) AS j
    FROM _sr_bf b WHERE b.user_id = e.user_id LIMIT 1
  ) bf ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('team', t.team, 'picks', t.picks, 'wins', t.wins, 'losses', t.losses, 'pushes', t.pushes) AS j
    FROM _sr_team t WHERE t.user_id = e.user_id AND t.picks >= 3
    ORDER BY t.picks DESC, t.wins DESC, t.team LIMIT 1
  ) ft ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('team', t.team, 'picks', t.picks, 'wins', t.wins, 'losses', t.losses, 'pushes', t.pushes) AS j
    FROM _sr_team t WHERE t.user_id = e.user_id AND t.wins >= 2 AND t.wins > t.losses
    ORDER BY t.wins DESC, t.losses ASC, t.points DESC, t.team LIMIT 1
  ) bt ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('team', t.team, 'picks', t.picks, 'wins', t.wins, 'losses', t.losses, 'pushes', t.pushes) AS j
    FROM _sr_team t WHERE t.user_id = e.user_id AND t.losses >= 2 AND t.losses > t.wins
    ORDER BY t.losses DESC, t.wins ASC, t.team LIMIT 1
  ) nt ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(z.label ORDER BY z.ord) AS prizes
    FROM (
      SELECT (x->>'place')::int AS ord, public.ordinal_label((x->>'place')::int) || ' place overall' AS label
      FROM jsonb_array_elements(v_results->'points') x
      WHERE (x->>'user_id')::uuid = e.user_id
      UNION ALL
      SELECT 100 + (x->>'place')::int,
             CASE WHEN (x->>'place')::int = 1 THEN 'Lock of the Week champion' ELSE 'Lock of the Week runner-up' END
      FROM jsonb_array_elements(v_results->'lock') x
      WHERE (x->>'user_id')::uuid = e.user_id
      UNION ALL
      SELECT 200, 'Best Finish champion'
      FROM jsonb_array_elements(v_results->'best_finish') x
      WHERE (x->>'user_id')::uuid = e.user_id
      UNION ALL
      SELECT 300, 'Bracket champion'
      WHERE (v_results->'bracket'->'winner'->>'user_id')::uuid = e.user_id
      UNION ALL
      SELECT 301, 'Bracket runner-up'
      WHERE (v_results->'bracket'->'second'->>'user_id')::uuid = e.user_id
      UNION ALL
      SELECT 400 + (w->>'week')::int, 'Week ' || (w->>'week') || ' winner'
      FROM jsonb_array_elements(v_results->'weekly') w, jsonb_array_elements(w->'winners') x
      WHERE (x->>'user_id')::uuid = e.user_id
    ) z
  ) pr ON true;

  GET DIAGNOSTICS v_players = ROW_COUNT;

  SELECT jsonb_build_object(
    'entrants', v_entrants,
    'paid', (SELECT count(*) FROM public.leaguesafe_payments lp WHERE lp.season = p_season AND lp.status = 'Paid'),
    'avg_points', v_avg,
    'total_picks', (SELECT sum(total_picks) FROM _sr_season),
    'wins', (SELECT sum(total_wins) FROM _sr_season),
    'losses', (SELECT sum(total_losses) FROM _sr_season),
    'pushes', (SELECT sum(total_pushes) FROM _sr_season),
    'win_pct', (SELECT round(100.0 * sum(total_wins) / NULLIF(sum(total_wins) + sum(total_losses), 0), 1) FROM _sr_season),
    'lock_wins', (SELECT sum(lock_wins) FROM _sr_season),
    'lock_losses', (SELECT sum(lock_losses) FROM _sr_season),
    'lock_pushes', (SELECT sum(lock_pushes) FROM _sr_season),
    'lock_win_pct', (SELECT round(100.0 * sum(lock_wins) / NULLIF(sum(lock_wins) + sum(lock_losses), 0), 1) FROM _sr_season),
    'perfect_weeks', (SELECT count(*) FROM _sr_week w WHERE w.picks_made >= 6 AND w.wins = w.picks_made),
    'high_week', (SELECT jsonb_build_object('display_name', s.display_name, 'week', w.week, 'points', w.total_points,
                                            'record', format('%s-%s-%s', w.wins, w.losses, w.pushes))
                  FROM _sr_week w JOIN _sr_season s ON s.user_id = w.user_id
                  ORDER BY w.total_points DESC, w.week, s.display_name LIMIT 1),
    'most_picked_team', (SELECT jsonb_build_object('team', t.team, 'picks', sum(t.picks), 'wins', sum(t.wins),
                                                   'losses', sum(t.losses), 'pushes', sum(t.pushes))
                         FROM _sr_team t GROUP BY t.team ORDER BY sum(t.picks) DESC, t.team LIMIT 1)
  ) INTO v_stats;

  INSERT INTO public.season_recaps (season, league, built_at)
  VALUES (p_season,
          jsonb_build_object('season', p_season, 'last_week', v_last, 'results', v_results, 'stats', v_stats),
          now())
  ON CONFLICT (season) DO UPDATE
    SET league = EXCLUDED.league, built_at = EXCLUDED.built_at, updated_at = now();

  RETURN jsonb_build_object('players', v_players, 'built_at', now());
END;
$function$;

-- -----------------------------------------------------------------------------
-- 6. The closeout screen
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.season_closeout(p_season integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_last integer := public.season_last_week(p_season);
BEGIN
  PERFORM public.assert_admin_or_server();

  RETURN jsonb_build_object(
    'season', p_season,
    'last_week', v_last,
    'last_week_is_set', EXISTS (SELECT 1 FROM public.season_settings s WHERE s.season = p_season),
    'state', public.season_state(p_season),
    'settings', (SELECT to_jsonb(s) FROM public.season_settings s WHERE s.season = p_season),
    'weeks', (SELECT jsonb_agg(jsonb_build_object(
                       'week', gs.week,
                       'games_selected', COALESCE(ws.games_selected, false),
                       'published', COALESCE(ws.leaderboard_complete, false)) ORDER BY gs.week)
              FROM generate_series(1, v_last) AS gs(week)
              LEFT JOIN public.week_settings ws ON ws.season = p_season AND ws.week = gs.week),
    'results', public.season_results(p_season),
    'recap', (SELECT jsonb_build_object(
                       'built_at', r.built_at,
                       'published_at', r.published_at,
                       'email_queued_at', r.email_queued_at,
                       'note', r.note,
                       'players', (SELECT count(*) FROM public.season_recap_players p WHERE p.season = p_season))
              FROM public.season_recaps r WHERE r.season = p_season)
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 7. Final, reopen, paid out
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finalize_season(p_season integer, p_appeals_close_on date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_last     integer := public.season_last_week(p_season);
  v_set      public.season_settings;
  v_open     text;
  v_today    date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_me       uuid := public.current_player_id();
  r          jsonb;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT * INTO v_set FROM public.season_settings WHERE season = p_season;
  IF v_set.paid_out_at IS NOT NULL THEN
    RAISE EXCEPTION 'The % season is already paid out.', p_season;
  END IF;
  IF v_set.finalized_at IS NOT NULL THEN
    RAISE EXCEPTION 'The % season is already final. Reopen it to recalculate.', p_season;
  END IF;

  SELECT string_agg(gs.week::text, ', ' ORDER BY gs.week) INTO v_open
  FROM generate_series(1, v_last) AS gs(week)
  LEFT JOIN public.week_settings ws ON ws.season = p_season AND ws.week = gs.week
  WHERE COALESCE(ws.leaderboard_complete, false) = false;
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'Not every week is published yet. Still open: Week %.', v_open;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.season_winners
    WHERE season = p_season AND bracket_winner_user_id IS NOT NULL AND bracket_second_user_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Enter the bracket winner and runner-up first.';
  END IF;

  IF p_appeals_close_on IS NOT NULL AND p_appeals_close_on < v_today THEN
    RAISE EXCEPTION 'The appeal deadline cannot be in the past.';
  END IF;

  -- Work the results out once, by building the recap, and store the winners
  -- from that same answer so the recap and the Winners tab cannot differ.
  PERFORM public.build_season_recap(p_season);
  SELECT rc.league->'results' INTO r FROM public.season_recaps rc WHERE rc.season = p_season;
  IF r IS NULL THEN
    RAISE EXCEPTION 'Could not work out the % results.', p_season;
  END IF;

  -- Store the winners. From here the Winners tab reads this row, so a later
  -- correction to a pick cannot quietly change who won.
  PERFORM public.get_or_create_season_winners(p_season);
  UPDATE public.season_winners SET
    point_winner_user_id     = (r->'points'->0->>'user_id')::uuid,
    point_second_user_id     = (r->'points'->1->>'user_id')::uuid,
    point_third_user_id      = (r->'points'->2->>'user_id')::uuid,
    point_fourth_user_id     = (r->'points'->3->>'user_id')::uuid,
    point_fifth_user_id      = (r->'points'->4->>'user_id')::uuid,
    point_sixth_user_id      = (r->'points'->5->>'user_id')::uuid,
    point_seventh_user_id    = (r->'points'->6->>'user_id')::uuid,
    point_eighth_user_id     = (r->'points'->7->>'user_id')::uuid,
    point_ninth_user_id      = (r->'points'->8->>'user_id')::uuid,
    point_tenth_user_id      = (r->'points'->9->>'user_id')::uuid,
    point_eleventh_user_id   = (r->'points'->10->>'user_id')::uuid,
    point_twelfth_user_id    = (r->'points'->11->>'user_id')::uuid,
    point_thirteenth_user_id = (r->'points'->12->>'user_id')::uuid,
    point_fourteenth_user_id = (r->'points'->13->>'user_id')::uuid,
    point_fifteenth_user_id  = (r->'points'->14->>'user_id')::uuid,
    lock_winner_user_id      = (r->'lock'->0->>'user_id')::uuid,
    lock_second_user_id      = (r->'lock'->1->>'user_id')::uuid,
    best_finish_user_id      = (r->'best_finish'->0->>'user_id')::uuid,
    weekly_winners = (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'week', (w->>'week')::int,
               'user_id', x->>'user_id',
               'display_name', x->>'display_name',
               'total_points', (x->>'points')::numeric
             ) ORDER BY (w->>'week')::int, x->>'display_name'), '[]'::jsonb)
      FROM jsonb_array_elements(r->'weekly') w, jsonb_array_elements(w->'winners') x),
    is_finalized = true,
    updated_at = now()
  WHERE season = p_season;

  INSERT INTO public.season_settings (season, last_week, finalized_at, finalized_by, appeals_close_on)
  VALUES (p_season, v_last, now(), v_me, p_appeals_close_on)
  ON CONFLICT (season) DO UPDATE
    SET finalized_at = now(), finalized_by = v_me,
        appeals_close_on = EXCLUDED.appeals_close_on, updated_at = now();

  RETURN jsonb_build_object('state', public.season_state(p_season));
END;
$function$;

-- Undo "final" while an appeal is still possible. Clears the stored winners so
-- the Winners tab goes back to working them out live, and keeps the bracket
-- winners, which were entered by hand.
CREATE OR REPLACE FUNCTION public.reopen_season(p_season integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_set public.season_settings;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT * INTO v_set FROM public.season_settings WHERE season = p_season;
  IF v_set.finalized_at IS NULL THEN
    RAISE EXCEPTION 'The % season is not final.', p_season;
  END IF;
  IF v_set.paid_out_at IS NOT NULL THEN
    RAISE EXCEPTION 'The % season is paid out. Undo "paid out" first if the results really have to change.', p_season;
  END IF;

  UPDATE public.season_winners SET
    point_winner_user_id = NULL, point_second_user_id = NULL, point_third_user_id = NULL,
    point_fourth_user_id = NULL, point_fifth_user_id = NULL, point_sixth_user_id = NULL,
    point_seventh_user_id = NULL, point_eighth_user_id = NULL, point_ninth_user_id = NULL,
    point_tenth_user_id = NULL, point_eleventh_user_id = NULL, point_twelfth_user_id = NULL,
    point_thirteenth_user_id = NULL, point_fourteenth_user_id = NULL, point_fifteenth_user_id = NULL,
    lock_winner_user_id = NULL, lock_second_user_id = NULL, best_finish_user_id = NULL,
    weekly_winners = '[]'::jsonb,
    is_finalized = false,
    updated_at = now()
  WHERE season = p_season;

  UPDATE public.season_settings
  SET finalized_at = NULL, finalized_by = NULL, updated_at = now()
  WHERE season = p_season;

  -- A recap of results that are open again should not stay up.
  UPDATE public.season_recaps SET published_at = NULL, updated_at = now() WHERE season = p_season;

  RETURN jsonb_build_object('state', public.season_state(p_season));
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_season_appeals_close(p_season integer, p_appeals_close_on date)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.assert_admin_or_server();

  IF NOT EXISTS (SELECT 1 FROM public.season_settings
                 WHERE season = p_season AND finalized_at IS NOT NULL AND paid_out_at IS NULL) THEN
    RAISE EXCEPTION 'The appeal deadline can only be changed while the season is final and not yet paid out.';
  END IF;

  UPDATE public.season_settings
  SET appeals_close_on = p_appeals_close_on, updated_at = now()
  WHERE season = p_season;

  RETURN jsonb_build_object('state', public.season_state(p_season));
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_season_paid_out(p_season integer, p_paid boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_set public.season_settings;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT * INTO v_set FROM public.season_settings WHERE season = p_season;
  IF v_set.finalized_at IS NULL THEN
    RAISE EXCEPTION 'Mark the % season final before marking it paid out.', p_season;
  END IF;

  UPDATE public.season_settings
  SET paid_out_at = CASE WHEN p_paid THEN now() ELSE NULL END,
      paid_out_by = CASE WHEN p_paid THEN public.current_player_id() ELSE NULL END,
      updated_at = now()
  WHERE season = p_season;

  RETURN jsonb_build_object('state', public.season_state(p_season));
END;
$function$;

-- -----------------------------------------------------------------------------
-- 8. Recap: note, publish, read
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_season_recap_note(p_season integer, p_note text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.assert_admin_or_server();

  INSERT INTO public.season_recaps (season, note)
  VALUES (p_season, NULLIF(btrim(p_note), ''))
  ON CONFLICT (season) DO UPDATE SET note = EXCLUDED.note, updated_at = now();

  RETURN jsonb_build_object('saved', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.publish_season_recap(p_season integer, p_publish boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.assert_admin_or_server();

  IF p_publish THEN
    IF public.season_state(p_season) = 'in_progress' THEN
      RAISE EXCEPTION 'Mark the % season final before publishing its recap.', p_season;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.season_recaps WHERE season = p_season AND built_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Build the recap before publishing it.';
    END IF;
  END IF;

  UPDATE public.season_recaps
  SET published_at = CASE WHEN p_publish THEN COALESCE(published_at, now()) ELSE NULL END,
      updated_at = now()
  WHERE season = p_season;

  RETURN jsonb_build_object('state', public.season_state(p_season));
END;
$function$;

-- What the recap page shows. A player gets their own summary and the league
-- results once the recap is published. An admin gets it as soon as it is built,
-- and may look at it as any player.
CREATE OR REPLACE FUNCTION public.get_season_recap(p_season integer, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_admin  boolean := public.is_current_user_admin();
  v_rec    public.season_recaps;
  v_set    public.season_settings;
  v_me     uuid;
  v_status jsonb;
BEGIN
  SELECT * INTO v_rec FROM public.season_recaps WHERE season = p_season;
  SELECT * INTO v_set FROM public.season_settings WHERE season = p_season;

  -- An appeal deadline kept from an earlier "final" means nothing once the
  -- results are open again.
  v_status := jsonb_build_object(
    'state', public.season_state(p_season),
    'finalized_at', v_set.finalized_at,
    'appeals_close_on', CASE WHEN v_set.finalized_at IS NOT NULL THEN v_set.appeals_close_on END,
    'paid_out_at', v_set.paid_out_at);

  IF v_rec.built_at IS NULL OR (v_rec.published_at IS NULL AND NOT v_admin) THEN
    RETURN jsonb_build_object('available', false, 'season', p_season, 'status', v_status);
  END IF;

  v_me := CASE WHEN v_admin AND p_user_id IS NOT NULL THEN p_user_id ELSE public.current_player_id() END;

  RETURN jsonb_build_object(
    'available', true,
    'season', p_season,
    'published', v_rec.published_at IS NOT NULL,
    'built_at', v_rec.built_at,
    'status', v_status,
    'league', v_rec.league,
    'note', v_rec.note,
    'me', (SELECT p.summary FROM public.season_recap_players p WHERE p.season = p_season AND p.user_id = v_me),
    'viewer_is_admin', v_admin);
END;
$function$;

-- -----------------------------------------------------------------------------
-- 9. Who may call what
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'set_season_last_week(integer, integer)',
    'season_results(integer)',
    'build_season_recap(integer)',
    'season_closeout(integer)',
    'finalize_season(integer, date)',
    'reopen_season(integer)',
    'set_season_appeals_close(integer, date)',
    'mark_season_paid_out(integer, boolean)',
    'save_season_recap_note(integer, text)',
    'publish_season_recap(integer, boolean)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', fn);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION public.get_season_recap(integer, uuid) TO anon, authenticated, service_role;
