-- Migration 264: one lock rule, and a sheet that cannot be half submitted
--
-- Week 13 of 2026 was the first week with games that locked before the
-- Saturday deadline, and eleven players finished it with sheets that were only
-- partly submitted. Two things went wrong, both silent:
--
--   * Seven had submitted, then edited after one of their games had locked.
--     The edit could only unsubmit the picks still open, the pick sheet treats
--     "any pick submitted" as "sheet submitted", so it kept showing
--     "Picks Submitted" with Submit disabled. Four or five picks each sat
--     unsubmitted with no way to put them back.
--   * Four pressed Submit with a pick on a game that had already locked. Submit
--     is one PATCH over the sheet and row security filters locked games out of
--     it, so five picks went in and one did not.
--
-- The commissioner's rule, which this encodes:
--
--   A pick is entered only if it was submitted when its game locked. From that
--   moment a submitted pick is frozen: it cannot be changed, removed or
--   unsubmitted. A pick that was NOT submitted when its game locked can never
--   be submitted. It does not count, and the player may remove it and pick a
--   game that has not locked. Everything else on the sheet stays editable until
--   its own game locks.
--
-- Counting a saved-but-unsubmitted pick at lock time was considered and
-- rejected: it would let a player hold a pick back, watch the game, and decide
-- afterwards whether to submit.
--
-- What changes:
--   1. The database and the pick sheet now agree on when a game locks. Row
--      security used COALESCE(custom_lock_time, deadline), which left a
--      Thursday game with no custom lock editable until Saturday: one player's
--      submitted Thursday pick was unsubmitted on Saturday, two days after the
--      game. It now uses game_effective_lock_time, and that never falls after
--      kickoff.
--   2. A player may delete their own UNSUBMITTED pick on a locked game while
--      the week is open. That is the swap.
--   3. submit_pick_sheet submits a sheet in one statement, all or nothing, and
--      refuses a sheet holding an unsubmitted pick on a locked game, naming it.
--      validate_pick_submission gets the same rule so a tab still running the
--      old code is refused too.
--
-- The emails and Week Review follow in 265.

-- ── 1. when a game locks ───────────────────────────────────────────────────
-- An explicit per-game lock wins; Thursday and Friday games otherwise lock at
-- 18:00 Central on game day; everything else rides the week deadline. Never
-- later than kickoff, whatever the above says.
CREATE OR REPLACE FUNCTION public.pick_lock_time(
  p_kickoff timestamptz, p_custom_lock timestamptz, p_deadline timestamptz
)
RETURNS timestamptz
LANGUAGE sql
STABLE
AS $function$
  SELECT LEAST(
    p_kickoff,
    CASE
      WHEN p_custom_lock IS NOT NULL THEN p_custom_lock
      WHEN extract(dow FROM p_kickoff AT TIME ZONE 'America/Chicago') IN (4, 5)
        THEN (date_trunc('day', p_kickoff AT TIME ZONE 'America/Chicago')
              + interval '18 hours') AT TIME ZONE 'America/Chicago'
      ELSE p_deadline
    END);
$function$;

CREATE OR REPLACE FUNCTION public.game_effective_lock_time(p_game_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT public.pick_lock_time(g.kickoff_time, g.custom_lock_time, ws.deadline)
  FROM public.games g
  LEFT JOIN public.week_settings ws ON ws.week = g.week AND ws.season = g.season
  WHERE g.id = p_game_id;
$function$;

-- The two helpers row security is built on now use the same clock.
CREATE OR REPLACE FUNCTION public.game_is_open_for_picks(p_game_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.games g
    JOIN public.week_settings ws ON ws.week = g.week AND ws.season = g.season
    WHERE g.id = p_game_id
      AND ws.picks_open = true
      AND now() < public.pick_lock_time(g.kickoff_time, g.custom_lock_time, ws.deadline)
  );
$function$;

CREATE OR REPLACE FUNCTION public.open_pick_game_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT g.id
  FROM public.games g
  JOIN public.week_settings ws ON ws.week = g.week AND ws.season = g.season
  WHERE ws.picks_open = true
    AND now() < public.pick_lock_time(g.kickoff_time, g.custom_lock_time, ws.deadline);
$function$;

-- ── 2. the swap ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.week_is_open_for_picks(p_week integer, p_season integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.week_settings ws
    WHERE ws.week = p_week AND ws.season = p_season
      AND ws.picks_open = true AND now() < ws.deadline
  );
$function$;
REVOKE ALL ON FUNCTION public.week_is_open_for_picks(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.week_is_open_for_picks(integer, integer) TO anon, authenticated, service_role;

-- UPDATE stays "before game lock" only, so nothing can flip `submitted` on a
-- locked pick in either direction. DELETE gains one case: a pick that is not
-- submitted, on a week that is still open. Such a pick was never entered and
-- never can be, so removing it gives away nothing. Once the week closes it
-- stays put, because Week Review reads unsubmitted sheets after the deadline.
DROP POLICY IF EXISTS "Users can delete own picks before game lock" ON public.picks;
DROP POLICY IF EXISTS "Users can delete own open or unsubmitted picks" ON public.picks;
CREATE POLICY "Users can delete own open or unsubmitted picks" ON public.picks
  FOR DELETE TO public
  USING (
    is_current_user(user_id)
    AND (
      game_is_open_for_picks(game_id)
      OR (submitted IS NOT TRUE AND week_is_open_for_picks(week, season))
    )
  );

-- ── 3. submitting ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.validate_pick_submission(p_week integer, p_season integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_player uuid := public.current_player_id();
  v_deadline timestamptz;
  v_errors text[] := '{}';
  v_stale uuid[] := '{}';
  v_pick_count integer;
  v_lock_count integer;
  r RECORD;
BEGIN
  IF v_player IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in',
      'errors', jsonb_build_array('You are not signed in. Sign out and back in, then try again.'));
  END IF;

  SELECT deadline INTO v_deadline
  FROM public.week_settings WHERE season = p_season AND week = p_week;

  -- Rule 1: the week must still be open right now.
  IF v_deadline IS NOT NULL AND now() > v_deadline THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'deadline_passed',
      'errors', jsonb_build_array(
        'The Week ' || p_week || ' deadline passed at ' ||
        to_char(v_deadline AT TIME ZONE 'America/Chicago', 'Dy Mon DD HH12:MI AM') ||
        ' CT. Picks can no longer be submitted.'));
  END IF;

  -- Rule 2: a pick that was not submitted when its game locked can never be
  -- entered. Checked before the counts: until it is replaced, "6 picks" is
  -- not a meaningful thing to say about this sheet.
  FOR r IN
    SELECT p.game_id, p.selected_team,
           (g.away_team || ' @ ' || g.home_team) AS matchup,
           to_char(public.game_effective_lock_time(g.id) AT TIME ZONE 'America/Chicago',
                   'Dy HH12:MI AM') AS locked_at
    FROM public.picks p
    JOIN public.games g ON g.id = p.game_id
    WHERE p.user_id = v_player AND p.week = p_week AND p.season = p_season
      AND NOT COALESCE(p.disqualified, false)
      AND p.submitted IS NOT TRUE
      AND now() >= public.game_effective_lock_time(g.id)
    ORDER BY g.kickoff_time
  LOOP
    v_stale := v_stale || r.game_id;
    v_errors := v_errors ||
      (r.selected_team || ' (' || r.matchup || ') locked at ' || r.locked_at ||
       ' CT before your picks were submitted, so it can''t be entered. ' ||
       'Remove it and choose a game that hasn''t locked yet.');
  END LOOP;

  IF array_length(v_stale, 1) IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'locked_unsubmitted',
      'errors', to_jsonb(v_errors), 'stale_game_ids', to_jsonb(v_stale));
  END IF;

  -- Live picks only: a dropped pick is not on the sheet.
  SELECT count(*), count(*) FILTER (WHERE is_lock)
  INTO v_pick_count, v_lock_count
  FROM public.picks
  WHERE user_id = v_player AND week = p_week AND season = p_season
    AND NOT COALESCE(disqualified, false);

  IF v_pick_count <> 6 THEN
    v_errors := v_errors || ('Your sheet has ' || v_pick_count || ' picks; exactly 6 are required.');
  END IF;
  IF v_lock_count <> 1 THEN
    v_errors := v_errors || ('Your sheet has ' || v_lock_count || ' Lock picks; exactly 1 is required.');
  END IF;

  -- Rule 3: nothing in the sheet may have been altered after its own game
  -- locked. An untouched pick on a locked game is fine.
  FOR r IN
    SELECT DISTINCT (g.away_team || ' @ ' || g.home_team) AS matchup,
           to_char(public.game_effective_lock_time(g.id) AT TIME ZONE 'America/Chicago',
                   'Dy HH12:MI AM') AS locked_at
    FROM public.picks p
    JOIN public.games g ON g.id = p.game_id
    WHERE p.user_id = v_player AND p.week = p_week AND p.season = p_season
      AND NOT COALESCE(p.disqualified, false)
      AND EXISTS (
        SELECT 1 FROM public.pick_change_log l
        WHERE l.user_id = v_player
          AND l.game_id = p.game_id
          AND l.week = p_week AND l.season = p_season
          AND l.change_type IN ('created','selection_changed','lock_set','lock_cleared')
          AND l.changed_at > public.game_effective_lock_time(g.id)
          -- Only the player's OWN post-lock edits count against them. A
          -- commissioner correction must not lock someone out of re-submitting
          -- the sheet the commissioner just fixed.
          AND COALESCE(l.actor_is_owner, true)
      )
  LOOP
    v_errors := v_errors ||
      (r.matchup || ' was changed after it locked (' || r.locked_at || ' CT). ' ||
       'That pick can''t be part of this submission.');
  END LOOP;

  IF array_length(v_errors, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  RETURN jsonb_build_object('ok', false, 'reason', 'invalid_sheet',
    'errors', to_jsonb(v_errors));
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_pick_submission(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_pick_submission(integer, integer) TO authenticated, service_role;

-- Submit the whole sheet or none of it. The pick sheet used to PATCH the rows
-- itself, and row security quietly dropped the locked ones from that PATCH.
-- Here every rule is checked first, and the write that follows touches only
-- picks that are still open: validation has already refused the sheet if any
-- unsubmitted pick is on a locked game.
CREATE OR REPLACE FUNCTION public.submit_pick_sheet(p_week integer, p_season integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_player uuid := public.current_player_id();
  v_verdict jsonb;
  v_already integer;
  v_submitted integer;
BEGIN
  v_verdict := public.validate_pick_submission(p_week, p_season);
  IF COALESCE((v_verdict->>'ok')::boolean, false) IS NOT TRUE THEN
    RETURN v_verdict;
  END IF;

  IF NOT public.week_is_open_for_picks(p_week, p_season) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'picks_closed',
      'errors', jsonb_build_array('Picks are not open for Week ' || p_week || '.'));
  END IF;

  SELECT count(*) INTO v_already
  FROM public.picks
  WHERE user_id = v_player AND week = p_week AND season = p_season
    AND submitted AND NOT COALESCE(disqualified, false);

  UPDATE public.picks
  SET submitted = true, submitted_at = now()
  WHERE user_id = v_player AND week = p_week AND season = p_season
    AND submitted IS NOT TRUE AND NOT COALESCE(disqualified, false);
  GET DIAGNOSTICS v_submitted = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'submitted', v_submitted, 'already_in', v_already);
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_pick_sheet(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_pick_sheet(integer, integer) TO authenticated, service_role;
