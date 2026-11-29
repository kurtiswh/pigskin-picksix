-- Migration 265: emails and Week Review stop treating one submitted pick as a submitted sheet
--
-- Companion to 264. In week 13 of 2026 eleven players had one or two picks in
-- and the rest not, and nothing told them or the commissioner:
--
--   * the unsubmit notice (262) only fired when a sheet went to ZERO submitted;
--   * "picks due soon" and the saved-but-not-submitted nudge both skipped
--     anyone with a single submitted pick;
--   * Week Review's unsubmitted list only held sheets with nothing submitted.
--
-- Every one of those now asks whether the whole sheet is in.
--
-- New here as well: a warning ahead of an EARLY lock. Under 264 a pick that is
-- not submitted when its game locks can never be entered, so a player sitting
-- on a saved Thursday pick is about to lose it. They get the nudge at the same
-- hours before that lock as everyone gets before the deadline.

-- ── what a sheet looks like, for an email ──────────────────────────────────
-- One place builds the pick list every email shows. `spread` is the picked
-- team's own number: games store the home team's, and the earlier payloads
-- printed that beside away teams too.
CREATE OR REPLACE FUNCTION public.pick_sheet_email_payload(p_user_id uuid, p_week integer, p_season integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'pickCount', count(*),
    'hasLock', COALESCE(bool_or(COALESCE(p.is_lock, false)), false),
    'lockedIn', count(*) FILTER (WHERE p.submitted),
    'picks', COALESCE(jsonb_agg(jsonb_build_object(
        'team', p.selected_team,
        'spread', CASE WHEN p.selected_team = g.home_team THEN COALESCE(g.spread, 0)
                       ELSE -COALESCE(g.spread, 0) END,
        'isLock', COALESCE(p.is_lock, false),
        'matchup', g.away_team || ' @ ' || g.home_team,
        'submitted', COALESCE(p.submitted, false),
        'locked', now() >= public.pick_lock_time(g.kickoff_time, g.custom_lock_time, ws.deadline),
        'lockAt', public.pick_lock_time(g.kickoff_time, g.custom_lock_time, ws.deadline)
      ) ORDER BY g.kickoff_time, g.id), '[]'::jsonb))
  FROM public.picks p
  JOIN public.games g ON g.id = p.game_id
  LEFT JOIN public.week_settings ws ON ws.week = p.week AND ws.season = p.season
  WHERE p.user_id = p_user_id AND p.week = p_week AND p.season = p_season
    AND NOT COALESCE(p.disqualified, false);
$function$;
REVOKE ALL ON FUNCTION public.pick_sheet_email_payload(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pick_sheet_email_payload(uuid, integer, integer) TO service_role;

-- ── the unsubmit notice ────────────────────────────────────────────────────
-- Fires when an edit leaves ANY pick unsubmitted, not only when the whole
-- sheet is. The pick sheet unsubmits in two statements (the edited pick, then
-- the rest), so a notice within the last ten seconds means this edit already
-- has one.
CREATE OR REPLACE FUNCTION public.queue_unsubmit_notice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_role text;
  tok text;
  r RECORD;
BEGIN
  -- Cheap exit: the scorer updates hundreds of picks at a time and none of
  -- those statements change `submitted`.
  IF NOT EXISTS (
    SELECT 1 FROM new_rows n JOIN old_rows o ON o.id = n.id
    WHERE o.submitted IS TRUE AND n.submitted IS NOT TRUE
  ) THEN
    RETURN NULL;
  END IF;

  -- Only changes made through the app. Maintenance SQL and server jobs carry no
  -- end-user claim, and a data fix that touches many sheets must not mail the
  -- league.
  v_role := nullif(current_setting('request.jwt.claims', true), '')::json->>'role';
  IF v_role IS DISTINCT FROM 'authenticated' THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT decrypted_secret INTO tok FROM vault.decrypted_secrets WHERE name = 'service_role_key';

    FOR r IN
      WITH changed AS (
        SELECT DISTINCT n.user_id, n.week, n.season
        FROM new_rows n JOIN old_rows o ON o.id = n.id
        WHERE o.submitted IS TRUE AND n.submitted IS NOT TRUE
      ),
      eligible AS (
        SELECT c.user_id, c.week, c.season, ws.deadline,
               lower(u.email) AS email,
               COALESCE(NULLIF(btrim(u.display_name), ''), split_part(u.email, '@', 1)) AS name
        FROM changed c
        JOIN public.users u ON u.id = c.user_id
        JOIN public.week_settings ws ON ws.week = c.week AND ws.season = c.season
        WHERE ws.deadline > now()                       -- still time to do something about it
          AND u.email IS NOT NULL AND btrim(u.email) <> ''
          AND u.email NOT LIKE '%\_merged\_%'
          -- one notice per edit
          AND NOT EXISTS (SELECT 1 FROM public.email_jobs j
                          WHERE j.user_id = c.user_id AND j.template_type = 'picks_unsubmit_notice'
                            AND j.week = c.week AND j.season = c.season
                            AND j.created_at > now() - interval '10 seconds')
          -- a runaway client cannot turn this into a mail cannon
          AND (SELECT count(*) FROM public.email_jobs j
               WHERE j.user_id = c.user_id AND j.template_type = 'picks_unsubmit_notice'
                 AND j.created_at > now() - interval '1 hour') < 6
      )
      INSERT INTO public.email_jobs (
        user_id, email, template_type, subject, html_content, text_content,
        payload, scheduled_for, status, attempts, week, season, claimed_at
      )
      SELECT e.user_id, e.email, 'picks_unsubmit_notice',
             format('⚠️ Your Week %s picks are no longer submitted', e.week),
             NULL, NULL,
             jsonb_build_object(
               'userDisplayName', e.name,
               'week', e.week, 'season', e.season,
               'deadline', e.deadline,
               'unsubmittedAt', now()
             ) || public.pick_sheet_email_payload(e.user_id, e.week, e.season),
             -- claimed_at is set so the cron path leaves the row to the
             -- immediate send below; it takes over only if that never lands.
             now(), 'pending', 0, e.week, e.season, now()
      FROM eligible e
      RETURNING id
    LOOP
      -- Queued inside this transaction, sent by pg_net's worker after it
      -- commits, so the processor finds the row when it looks.
      IF tok IS NOT NULL THEN
        PERFORM net.http_post(
          url := 'https://zgdaqbnpgrabbnljmiqy.supabase.co/functions/v1/process-reminders',
          body := jsonb_build_object('jobId', r.id),
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || tok),
          timeout_milliseconds := 20000
        );
      END IF;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    -- Saving a pick matters more than mailing about it.
    RAISE WARNING 'queue_unsubmit_notice failed: %', SQLERRM;
  END;

  RETURN NULL;
END;
$function$;

-- The immediate send. The pick list is rebuilt here, a second or two after the
-- edit, because the notice is queued by the FIRST of the edit's two statements
-- and would otherwise describe the sheet halfway through it.
CREATE OR REPLACE FUNCTION public.claim_unsubmit_notice(p_job_id uuid)
RETURNS TABLE (
  job_id uuid, to_email text, job_type text, job_subject text,
  job_payload jsonb, job_week integer, job_season integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_quota integer;
  v_pct integer;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT rc.monthly_quota, rc.reminder_ceiling_pct INTO v_quota, v_pct
  FROM public.reminder_config rc;
  IF v_quota IS NOT NULL AND public.email_sends_this_month() >= v_quota * v_pct / 100 THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.email_jobs j
  SET claimed_at = now(), attempts = COALESCE(j.attempts, 0) + 1,
      payload = CASE WHEN j.user_id IS NULL THEN j.payload
                     ELSE j.payload || public.pick_sheet_email_payload(j.user_id, j.week, j.season) END
  WHERE j.id = p_job_id
    AND j.status = 'pending'
    AND j.template_type = 'picks_unsubmit_notice'
    AND COALESCE(j.attempts, 0) = 0
    -- Still something not entered. If the player has already submitted again
    -- the newer email is the confirmation, and this notice would contradict it.
    AND (j.user_id IS NULL OR EXISTS (
          SELECT 1 FROM public.picks p
          WHERE p.user_id = j.user_id AND p.week = j.week AND p.season = j.season
            AND p.submitted IS NOT TRUE AND NOT COALESCE(p.disqualified, false)))
  RETURNING j.id, j.email, j.template_type, j.subject, j.payload, j.week, j.season;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_unsubmit_notice(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_unsubmit_notice(uuid) TO service_role;

-- ── reminders: "already entered" means all six ─────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_due_reminder_emails(p_limit integer DEFAULT 100)
RETURNS TABLE (
  job_id uuid, to_email text, job_type text, job_subject text,
  job_payload jsonb, job_week integer, job_season integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  c_types constant text[] := public.reminder_email_types();
  v_quota integer;
  v_pct integer;
  v_room integer;
BEGIN
  PERFORM public.assert_admin_or_server();

  -- A row is "free" when no run holds a live claim on it.
  -- 1. The week it is about has closed.
  UPDATE public.email_jobs j
  SET status = 'cancelled', error_message = 'Not sent: the week''s deadline had passed'
  FROM public.week_settings ws
  WHERE ws.season = j.season AND ws.week = j.week
    AND j.status = 'pending' AND j.template_type = ANY (c_types)
    AND j.scheduled_for <= now()
    AND (j.claimed_at IS NULL OR j.claimed_at < now() - interval '10 minutes')
    AND ws.deadline <= now();

  -- 2. Too late to mean anything. Jobs used to sit pending forever instead.
  UPDATE public.email_jobs j
  SET status = 'cancelled', error_message = 'Not sent: more than 3 hours past its scheduled time'
  WHERE j.status = 'pending' AND j.template_type = ANY (c_types)
    AND j.scheduled_for < now() - interval '3 hours'
    AND (j.claimed_at IS NULL OR j.claimed_at < now() - interval '10 minutes');

  -- 3. Tried three times already.
  UPDATE public.email_jobs j
  SET status = 'failed',
      error_message = COALESCE(j.error_message, 'Gave up after 3 attempts')
  WHERE j.status = 'pending' AND j.template_type = ANY (c_types)
    AND j.scheduled_for <= now()
    AND j.attempts >= 3
    AND (j.claimed_at IS NULL OR j.claimed_at < now() - interval '10 minutes');

  -- 4. The player is already entered: a submitted sheet, or an anonymous entry
  --    that is counting (the same test Week Review uses, migration 247).
  UPDATE public.email_jobs j
  SET status = 'cancelled', error_message = 'Not sent: picks already submitted'
  WHERE j.status = 'pending' AND j.template_type = ANY (c_types)
    AND j.scheduled_for <= now()
    AND (j.claimed_at IS NULL OR j.claimed_at < now() - interval '10 minutes')
    AND j.user_id IS NOT NULL AND j.week IS NOT NULL AND j.season IS NOT NULL
    AND (
      -- All six in. One frozen pick on a locked game is not "submitted": in
      -- week 13 of 2026 this test was "any submitted pick", and it skipped
      -- eleven players with most of their sheet unsubmitted at every reminder.
      (SELECT count(*) FROM public.picks p
        WHERE p.user_id = j.user_id AND p.week = j.week AND p.season = j.season
          AND p.submitted AND NOT COALESCE(p.disqualified, false)) >= 6
      OR EXISTS (SELECT 1 FROM public.anonymous_picks a
                 WHERE a.assigned_user_id = j.user_id AND a.week = j.week AND a.season = j.season
                   AND a.show_on_leaderboard AND NOT COALESCE(a.disqualified, false))
    );

  -- 5. "Picks due soon" goes to paid entries only, re-checked here because a
  --    register re-upload can flip someone after their job was queued. The
  --    saved-but-not-submitted emails are exempt: picks count during the grace
  --    period regardless of payment, and those emails never mention money.
  UPDATE public.email_jobs j
  SET status = 'cancelled', error_message = 'Not sent: entry not marked paid'
  WHERE j.status = 'pending' AND j.template_type IN ('pick_reminder','deadline_alert')
    AND j.scheduled_for <= now()
    AND (j.claimed_at IS NULL OR j.claimed_at < now() - interval '10 minutes')
    AND j.user_id IS NOT NULL AND j.season IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.leaguesafe_payments lp
                    WHERE lp.user_id = j.user_id AND lp.season = j.season AND lp.status = 'Paid');

  -- 6. Stay under the send ceiling. Rows left pending here are picked up by a
  --    later run if room appears, or expire through steps 1 and 2.
  SELECT rc.monthly_quota, rc.reminder_ceiling_pct INTO v_quota, v_pct
  FROM public.reminder_config rc;
  v_room := GREATEST(COALESCE(p_limit, 0), 0);
  IF v_quota IS NOT NULL THEN
    v_room := LEAST(v_room, GREATEST((v_quota * v_pct / 100) - public.email_sends_this_month(), 0));
  END IF;
  IF v_room = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT j.id
    FROM public.email_jobs j
    WHERE j.status = 'pending' AND j.template_type = ANY (c_types)
      AND j.scheduled_for <= now()
      AND (j.claimed_at IS NULL OR j.claimed_at < now() - interval '10 minutes')
    ORDER BY (j.template_type = 'picks_unsubmit_notice') DESC, j.scheduled_for, j.created_at
    LIMIT v_room
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.email_jobs j
  SET claimed_at = now(), attempts = COALESCE(j.attempts, 0) + 1
  FROM due
  WHERE j.id = due.id
  RETURNING j.id, j.email, j.template_type, j.subject, j.payload, j.week, j.season;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_due_reminder_emails(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_reminder_emails(integer) TO service_role;

-- ── the nudge audience ─────────────────────────────────────────────────────
-- Anyone with a pick that is not entered, unless six already are. Same columns
-- as before; each pick now carries `submitted`, `locked` and `lockAt`, and a
-- sheet holding an unsubmitted pick on a locked game gets its own tier, since
-- "press Submit" is the wrong advice for it.
CREATE OR REPLACE FUNCTION public.unsubmitted_pick_audience(p_week integer, p_season integer)
RETURNS TABLE(user_id uuid, email text, display_name text, pick_count bigint, has_lock boolean, tier text, picks jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    u.id, u.email, COALESCE(NULLIF(btrim(u.display_name), ''), 'there'),
    (s.payload->>'pickCount')::bigint,
    (s.payload->>'hasLock')::boolean,
    CASE
      WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(s.payload->'picks') x
                   WHERE NOT (x->>'submitted')::boolean AND (x->>'locked')::boolean) THEN 'replace'
      WHEN (s.payload->>'pickCount')::int = 6 AND (s.payload->>'hasLock')::boolean THEN 'complete'
      WHEN (s.payload->>'pickCount')::int = 6 THEN 'no_lock'
      ELSE 'partial'
    END,
    s.payload->'picks'
  FROM (
    SELECT DISTINCT p.user_id
    FROM public.picks p
    WHERE p.week = p_week AND p.season = p_season
      AND p.submitted IS NOT TRUE AND NOT COALESCE(p.disqualified, false)
  ) c
  JOIN public.users u ON u.id = c.user_id
  CROSS JOIN LATERAL (SELECT public.pick_sheet_email_payload(u.id, p_week, p_season) AS payload) s
  WHERE u.email IS NOT NULL AND btrim(u.email) <> ''
    AND u.email NOT LIKE '%\_merged\_%'
    AND COALESCE((u.preferences->>'email_notifications')::boolean, true) = true
    AND COALESCE((u.preferences->>'pick_reminders')::boolean, true) = true
    AND (s.payload->>'lockedIn')::int < 6;
$function$;

REVOKE ALL ON FUNCTION public.unsubmitted_pick_audience(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unsubmitted_pick_audience(integer, integer) TO authenticated, service_role;

-- ── warning ahead of an early lock ─────────────────────────────────────────
-- For players holding an unsubmitted pick on a game that locks at p_lock_at.
-- Keyed on hoursBeforeLock, not hoursBefore, so it never collides with the
-- deadline nudge's own "already sent" test.
CREATE OR REPLACE FUNCTION public.queue_early_lock_nudges(
  p_season integer, p_week integer, p_lock_at timestamptz, p_hours_before numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_deadline timestamptz;
  v_queued integer;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT deadline INTO v_deadline
  FROM public.week_settings WHERE season = p_season AND week = p_week;

  INSERT INTO public.email_jobs (
    user_id, email, template_type, subject, html_content, text_content,
    payload, scheduled_for, status, attempts, week, season
  )
  SELECT
    a.user_id, a.email, 'picks_unsubmitted',
    format('⏰ A Week %s pick of yours locks soon and isn''t submitted', p_week),
    NULL, NULL,
    jsonb_build_object(
      'userDisplayName', a.display_name,
      'week', p_week, 'season', p_season,
      'deadline', v_deadline,
      'tier', 'early_lock',
      'pickCount', a.pick_count,
      'hasLock', a.has_lock,
      'picks', a.picks,
      'earlyLockAt', p_lock_at,
      'hoursBeforeLock', p_hours_before
    ),
    now(), 'pending', 0, p_week, p_season
  FROM public.unsubmitted_pick_audience(p_week, p_season) a
  WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(a.picks) x
                WHERE NOT (x->>'submitted')::boolean
                  AND (x->>'lockAt')::timestamptz = p_lock_at)
    AND NOT EXISTS (
      SELECT 1 FROM public.email_jobs j
      WHERE j.user_id = a.user_id
        AND j.template_type = 'picks_unsubmitted'
        AND j.week = p_week AND j.season = p_season
        AND (j.payload->>'earlyLockAt')::timestamptz = p_lock_at
        AND (j.payload->>'hoursBeforeLock')::numeric = p_hours_before
        AND j.status <> 'cancelled'
    );

  GET DIAGNOSTICS v_queued = ROW_COUNT;
  RETURN jsonb_build_object('queued', v_queued);
END;
$function$;
REVOKE ALL ON FUNCTION public.queue_early_lock_nudges(integer, integer, timestamptz, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.queue_early_lock_nudges(integer, integer, timestamptz, numeric) TO service_role;

-- The sweep now has two kinds of mark to watch in an open week: the deadline,
-- and each lock that falls before it.
CREATE OR REPLACE FUNCTION public.reminder_sweep()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  w RECORD;
  e RECORD;
  h numeric;
  v_hours numeric[];
  v_result jsonb;
  v_queued integer := 0;
  v_early integer := 0;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT rc.nudge_hours INTO v_hours FROM public.reminder_config rc;
  IF v_hours IS NULL OR array_length(v_hours, 1) IS NULL THEN
    RETURN jsonb_build_object('nudges_queued', 0, 'early_lock_nudges_queued', 0);
  END IF;

  FOR w IN
    SELECT ws.season, ws.week, ws.deadline
    FROM public.week_settings ws
    WHERE ws.picks_open AND ws.deadline > now()
  LOOP
    -- the deadline
    FOREACH h IN ARRAY v_hours LOOP
      -- inside this mark's 30-minute window, and not already done for the week
      IF now() >= w.deadline - make_interval(mins => (h * 60)::int)
         AND now() <  w.deadline - make_interval(mins => (h * 60)::int) + interval '30 minutes'
         AND NOT EXISTS (
           SELECT 1 FROM public.email_jobs j
           WHERE j.template_type = 'picks_unsubmitted'
             AND j.season = w.season AND j.week = w.week
             AND (j.payload->>'hoursBefore')::numeric = h)
      THEN
        v_result := public.queue_unsubmitted_pick_nudges(w.season, w.week, h, false, true);
        v_queued := v_queued + COALESCE((v_result->>'queued')::int, 0);
      END IF;
    END LOOP;

    -- each lock that comes before the deadline
    FOR e IN
      SELECT DISTINCT public.pick_lock_time(g.kickoff_time, g.custom_lock_time, w.deadline) AS lock_at
      FROM public.games g
      WHERE g.season = w.season AND g.week = w.week
    LOOP
      CONTINUE WHEN e.lock_at IS NULL OR e.lock_at >= w.deadline OR e.lock_at <= now();
      FOREACH h IN ARRAY v_hours LOOP
        IF now() >= e.lock_at - make_interval(mins => (h * 60)::int)
           AND now() <  e.lock_at - make_interval(mins => (h * 60)::int) + interval '30 minutes'
           AND NOT EXISTS (
             SELECT 1 FROM public.email_jobs j
             WHERE j.template_type = 'picks_unsubmitted'
               AND j.season = w.season AND j.week = w.week
               AND (j.payload->>'earlyLockAt')::timestamptz = e.lock_at
               AND (j.payload->>'hoursBeforeLock')::numeric = h)
        THEN
          v_result := public.queue_early_lock_nudges(w.season, w.week, e.lock_at, h);
          v_early := v_early + COALESCE((v_result->>'queued')::int, 0);
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('nudges_queued', v_queued, 'early_lock_nudges_queued', v_early);
END;
$function$;
REVOKE ALL ON FUNCTION public.reminder_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reminder_sweep() TO service_role;

-- ── Week Review ────────────────────────────────────────────────────────────
-- The list now holds every sheet with a pick that is not entered, including
-- the partly submitted ones that never appeared in it. Two columns are added
-- at the end. A pick that was not submitted before an EARLY game locked is not
-- countable under the rule in 264: it is left out of the pick and Lock counts,
-- which makes such a sheet "short" rather than complete, and the approve
-- function below leaves it unsubmitted.
DROP FUNCTION IF EXISTS public.wr_unsubmitted_entries(integer, integer);

CREATE FUNCTION public.wr_unsubmitted_entries(p_week integer, p_season integer)
RETURNS TABLE(
  user_id uuid, display_name text, email text,
  picks bigint, has_lock boolean, complete boolean,
  last_touch timestamptz,
  lock_count integer, picks_after_lock integer, changes_after_kickoff integer,
  already_counted boolean, is_paid boolean,
  approvable boolean, blockers text,
  -- countable with the short-sheet override: only the pick/lock count is off
  approvable_short boolean,
  -- blockers the override cannot get past; null when approvable_short
  hard_blockers text,
  -- picks already entered: above zero means the sheet is partly submitted
  submitted_picks integer,
  -- not submitted when an early game locked; never countable
  locked_unsubmitted integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.assert_admin_or_server();

  RETURN QUERY
  WITH pk AS (
    SELECT p.*,
           public.game_effective_lock_time(p.game_id) AS lock_at,
           (SELECT ws.deadline FROM public.week_settings ws
             WHERE ws.week = p.week AND ws.season = p.season) AS week_deadline
    FROM public.picks p
    WHERE p.season = p_season AND p.week = p_week
  ), flagged AS (
    SELECT r.*,
           (r.submitted IS NOT TRUE AND NOT r.disqualified
            AND r.lock_at < r.week_deadline AND r.lock_at <= now()) AS early_stale
    FROM pk r
  ), sheets AS (
    SELECT
      u.id AS uid,
      COALESCE(u.display_name, split_part(u.email, '@', 1)) AS nm,
      lower(u.email) AS em,
      count(*) FILTER (WHERE NOT f.disqualified AND NOT f.early_stale) AS n_picks,
      count(*) FILTER (WHERE f.is_lock AND NOT f.disqualified AND NOT f.early_stale)::int AS n_locks,
      count(*) FILTER (WHERE f.created_at > f.lock_at)::int AS n_late,
      max(f.created_at) AS touched,
      count(*) FILTER (WHERE f.submitted AND NOT f.disqualified)::int AS n_submitted,
      count(*) FILTER (WHERE f.early_stale)::int AS n_early_stale
    FROM flagged f
    JOIN public.users u ON u.id = f.user_id
    GROUP BY u.id, u.display_name, u.email
    HAVING count(*) FILTER (WHERE f.submitted IS NOT TRUE AND NOT f.disqualified) > 0
  ), checked AS (
    SELECT s.*,
      (SELECT count(*) FROM public.pick_change_log c
        WHERE c.user_id = s.uid AND c.season = p_season AND c.week = p_week
          AND c.after_kickoff
          -- taking an unsubmitted pick off a locked game is the swap 264
          -- allows, not a change to a pick that was in play
          AND c.change_type <> 'deleted')::int AS n_changed_late,
      EXISTS (SELECT 1 FROM public.anonymous_picks a
              WHERE a.assigned_user_id = s.uid AND a.season = p_season AND a.week = p_week
                AND a.show_on_leaderboard AND NOT COALESCE(a.disqualified, false)) AS has_anon,
      EXISTS (SELECT 1 FROM public.leaguesafe_payments l
              WHERE l.user_id = s.uid AND l.season = p_season AND l.status = 'Paid') AS paid
    FROM sheets s
  ), judged AS (
    SELECT c.*,
      NULLIF(btrim(concat_ws('; ',
        CASE WHEN c.n_picks = 0 THEN 'no live picks' END,
        CASE WHEN c.n_picks > 6 THEN c.n_picks || ' picks, max 6' END,
        CASE WHEN c.n_locks > 1 THEN c.n_locks || ' locks, max 1' END,
        CASE WHEN c.n_late > 0 THEN c.n_late || ' pick(s) made after that game locked' END,
        CASE WHEN c.n_changed_late > 0 THEN c.n_changed_late || ' pick change(s) after kickoff' END,
        CASE WHEN c.has_anon THEN 'already counting an anonymous entry this week' END)), '') AS hard
    FROM checked c
  )
  SELECT
    j.uid, j.nm, j.em, j.n_picks, j.n_locks > 0, (j.n_picks = 6 AND j.n_locks = 1),
    j.touched, j.n_locks, j.n_late, j.n_changed_late,
    j.has_anon, j.paid,
    (j.n_picks = 6 AND j.n_locks = 1 AND j.hard IS NULL),
    btrim(concat_ws('; ',
      CASE WHEN j.n_picks <> 6 THEN j.n_picks || ' picks, needs 6' END,
      CASE WHEN j.n_locks <> 1 THEN j.n_locks || ' locks, needs 1' END,
      CASE WHEN j.n_early_stale > 0 THEN j.n_early_stale || ' pick(s) not submitted before an early game locked, not countable' END,
      CASE WHEN j.n_late > 0 THEN j.n_late || ' pick(s) made after that game locked' END,
      CASE WHEN j.n_changed_late > 0 THEN j.n_changed_late || ' pick change(s) after kickoff' END,
      CASE WHEN j.has_anon THEN 'already counting an anonymous entry this week' END)),
    (j.hard IS NULL AND NOT (j.n_picks = 6 AND j.n_locks = 1)),
    j.hard,
    j.n_submitted,
    j.n_early_stale
  FROM judged j
  ORDER BY (j.n_picks = 6 AND j.n_locks = 1) DESC, (j.hard IS NULL) DESC, j.touched DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.wr_unsubmitted_entries(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wr_unsubmitted_entries(integer, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.wr_approve_unsubmitted_sheet(
  p_user_id uuid, p_week integer, p_season integer, p_note text DEFAULT NULL,
  p_allow_short boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  r RECORD;
  v_updated int;
  v_note text;
  v_how text;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT * INTO r FROM public.wr_unsubmitted_entries(p_week, p_season) e
  WHERE e.user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No unsubmitted sheet for that player in week % of %', p_week, p_season;
  END IF;

  v_how := CASE WHEN r.submitted_picks > 0
    THEN format('The sheet was partly submitted (%s pick(s) already in); the rest were left unsubmitted.', r.submitted_picks)
    ELSE 'Submit was never pressed.' END;

  IF r.approvable THEN
    v_note := format(
      'Approved by the commissioner %s: complete sheet of 6 picks with a lock, every pick made before its game locked, nothing else counting for the week. %s submitted_at is the time of approval, not back-dated.',
      to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD'), v_how);
  ELSIF r.approvable_short AND p_allow_short THEN
    v_note := format(
      'Approved by the commissioner %s as a SHORT sheet: %s pick(s), %s lock(s); missing picks score nothing. Every pick made before its game locked, nothing else counting for the week. %s submitted_at is the time of approval, not back-dated.',
      to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD'), r.picks, r.lock_count, v_how);
  ELSIF r.approvable_short THEN
    RAISE EXCEPTION 'Cannot approve %: %. Counting a short sheet needs the short-sheet override.',
      r.display_name, r.blockers;
  ELSE
    RAISE EXCEPTION 'Cannot approve %: %', r.display_name, COALESCE(r.hard_blockers, r.blockers);
  END IF;

  -- A pick that was not submitted before an early game locked stays out: it
  -- could never have been entered (migration 264).
  UPDATE public.picks p
  SET submitted = true,
      submitted_at = now(),
      admin_note = COALESCE(p_note, v_note)
  WHERE p.user_id = p_user_id AND p.season = p_season AND p.week = p_week
    AND p.submitted = false
    AND NOT p.disqualified
    AND NOT (public.game_effective_lock_time(p.game_id) <
             (SELECT ws.deadline FROM public.week_settings ws
               WHERE ws.week = p.week AND ws.season = p.season));
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN jsonb_build_object(
    'approved', true, 'player', r.display_name, 'picks_counted', v_updated,
    'short', NOT r.approvable, 'week', p_week, 'season', p_season);
END;
$function$;

REVOKE ALL ON FUNCTION public.wr_approve_unsubmitted_sheet(uuid, integer, integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wr_approve_unsubmitted_sheet(uuid, integer, integer, text, boolean) TO authenticated, service_role;
