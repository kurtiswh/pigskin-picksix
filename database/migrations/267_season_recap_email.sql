-- =============================================================================
-- 267_season_recap_email.sql
--
-- Sending the season recap by email. Kept apart from migration 266 on purpose:
-- 266 only stores things and can sit in the database unused, while this file
-- is what lets an admin put mail in 660 inboxes. Apply it together with a
-- deploy of the send-email Edge Function, which has to know how to render a
-- 'season_recap' job before one is queued.
--
-- A job carries the season and the player, not the content. send-email reads
-- the recap snapshot when it sends (see _shared/renderJob.ts), so a draft
-- rebuilt between queueing and sending goes out with the newer numbers.
--
-- The existing recap drain (send_pending_recap, on the "recap-send" cron job,
-- every minute) is taught to pick these up, rather than adding a second drain.
-- =============================================================================

ALTER TABLE public.email_jobs DROP CONSTRAINT IF EXISTS email_jobs_template_type_check;
ALTER TABLE public.email_jobs ADD CONSTRAINT email_jobs_template_type_check
  CHECK (template_type = ANY (ARRAY[
    'pick_reminder', 'deadline_alert', 'weekly_results', 'game_completed', 'picks_submitted',
    'week_opened', 'password_reset', 'preseason', 'weekly_recap', 'picks_unsubmitted',
    'picks_unsubmit_notice', 'season_recap'
  ]));

-- Who gets it: everyone with a recap row (the paid entrants) who has an email
-- address and has not turned email off. The same test wr_recap_recipients uses.
CREATE OR REPLACE FUNCTION public.season_recap_recipients(p_season integer)
RETURNS TABLE(user_id uuid, email text, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT p.user_id, u.email, u.display_name
  FROM public.season_recap_players p
  JOIN public.users u ON u.id = p.user_id
  WHERE p.season = p_season
    AND u.email IS NOT NULL AND btrim(u.email) <> ''
    AND u.email NOT LIKE '%\_merged\_%'
    AND COALESCE((u.preferences->>'email_notifications')::boolean, true) = true
  ORDER BY u.display_name;
$function$;

-- One test, to any address, showing any player's recap. Sent straight away by
-- the caller with the one-time token, the way the weekly recap test is.
CREATE OR REPLACE FUNCTION public.queue_season_recap_test(
  p_season integer, p_to_email text, p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_user   uuid;
  v_name   text;
  v_job    uuid;
  v_token  uuid := gen_random_uuid();
BEGIN
  PERFORM public.assert_admin_or_server();

  IF p_to_email IS NULL OR btrim(p_to_email) = '' THEN
    RAISE EXCEPTION 'Enter an address to send the test to.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.season_recaps WHERE season = p_season AND built_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Build the recap draft first.';
  END IF;

  -- Whose recap to show: the player asked for, else the admin's own.
  v_user := COALESCE(p_user_id, public.current_player_id());
  SELECT p.summary->>'display_name' INTO v_name
  FROM public.season_recap_players p WHERE p.season = p_season AND p.user_id = v_user;

  INSERT INTO public.email_jobs (
    user_id, email, template_type, subject, html_content, text_content,
    payload, send_token, scheduled_for, status, attempts
  ) VALUES (
    NULL, btrim(p_to_email), 'season_recap',
    format('[TEST] %s season recap', p_season), NULL, NULL,
    jsonb_build_object('season', p_season, 'userId', v_user,
                       'displayName', COALESCE(v_name, 'there'), 'isTest', true),
    v_token, now(), 'pending', 0
  )
  RETURNING id INTO v_job;

  RETURN jsonb_build_object('job_id', v_job, 'send_token', v_token);
END;
$function$;

-- The real send: once per season, and only for a published recap of a season
-- that is final. email_queued_at is stamped as the jobs are queued, so a
-- double-click or a second admin cannot send it twice.
CREATE OR REPLACE FUNCTION public.queue_season_recap_emails(p_season integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_rec     public.season_recaps;
  v_queued  integer;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT * INTO v_rec FROM public.season_recaps WHERE season = p_season FOR UPDATE;
  IF v_rec.built_at IS NULL THEN
    RAISE EXCEPTION 'Build the recap first.';
  END IF;
  IF public.season_state(p_season) = 'in_progress' THEN
    RAISE EXCEPTION 'Mark the % season final before emailing its recap.', p_season;
  END IF;
  IF v_rec.published_at IS NULL THEN
    RAISE EXCEPTION 'Publish the recap page first. The email links to it.';
  END IF;
  IF v_rec.email_queued_at IS NOT NULL THEN
    RAISE EXCEPTION 'The % recap was already emailed.', p_season;
  END IF;

  INSERT INTO public.email_jobs (
    user_id, email, template_type, subject, html_content, text_content,
    payload, scheduled_for, status, attempts
  )
  SELECT r.user_id, r.email, 'season_recap',
         format('%s season recap', p_season), NULL, NULL,
         jsonb_build_object('season', p_season, 'userId', r.user_id, 'displayName', r.display_name),
         now(), 'pending', 0
  FROM public.season_recap_recipients(p_season) r;

  GET DIAGNOSTICS v_queued = ROW_COUNT;

  UPDATE public.season_recaps SET email_queued_at = now(), updated_at = now() WHERE season = p_season;

  RETURN jsonb_build_object('queued', v_queued);
END;
$function$;

CREATE OR REPLACE FUNCTION public.season_recap_send_progress(p_season integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_sent integer; v_failed integer; v_pending integer; v_total integer;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT count(*) FILTER (WHERE status = 'sent'),
         count(*) FILTER (WHERE status = 'failed'),
         count(*) FILTER (WHERE status = 'pending'),
         count(*)
  INTO v_sent, v_failed, v_pending, v_total
  FROM public.email_jobs
  WHERE template_type = 'season_recap'
    AND (payload->>'season')::int = p_season
    AND (payload->>'isTest') IS DISTINCT FROM 'true';

  RETURN jsonb_build_object('sent', v_sent, 'failed', v_failed, 'pending', v_pending, 'total', v_total);
END;
$function$;

-- The recap drain, now for both kinds of recap. Unchanged otherwise: p_post_id
-- still narrows a weekly recap to one post, and season recap jobs are only
-- picked up by the unfiltered call the cron job makes.
CREATE OR REPLACE FUNCTION public.send_pending_recap(p_batch integer DEFAULT 40, p_post_id uuid DEFAULT NULL::uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  j record;
  tok text;
  resp http_response;
  url text := 'https://zgdaqbnpgrabbnljmiqy.supabase.co/functions/v1/send-email';
  v_sent integer := 0;
  v_failed integer := 0;
  v_remaining integer;
BEGIN
  PERFORM public.assert_admin_or_server();

  SELECT decrypted_secret INTO tok FROM vault.decrypted_secrets WHERE name = 'service_role_key';
  IF tok IS NULL THEN RAISE EXCEPTION 'Vault service_role_key missing'; END IF;
  PERFORM http_set_curlopt('CURLOPT_TIMEOUT_MS', '25000');

  FOR j IN
    SELECT id FROM public.email_jobs
    WHERE status = 'pending'
      AND scheduled_for <= now()
      AND (
        (template_type = 'weekly_recap' AND (p_post_id IS NULL OR payload->>'postId' = p_post_id::text))
        OR (template_type = 'season_recap' AND p_post_id IS NULL)
      )
    ORDER BY created_at
    LIMIT p_batch
    FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      SELECT * INTO resp FROM http((
        'POST', url,
        ARRAY[http_header('Authorization', 'Bearer ' || tok)],
        'application/json',
        jsonb_build_object('jobId', j.id)::text
      )::http_request);

      IF resp.status BETWEEN 200 AND 299 THEN
        v_sent := v_sent + 1;
      ELSE
        UPDATE public.email_jobs
          SET status = 'failed', error_message = left(resp.content, 300),
              attempts = attempts + 1, updated_at = now()
          WHERE id = j.id;
        v_failed := v_failed + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.email_jobs
        SET status = 'failed', error_message = SQLERRM,
            attempts = attempts + 1, updated_at = now()
        WHERE id = j.id;
      v_failed := v_failed + 1;
    END;
  END LOOP;

  SELECT count(*) INTO v_remaining
  FROM public.email_jobs
  WHERE status = 'pending'
    AND (
      (template_type = 'weekly_recap' AND (p_post_id IS NULL OR payload->>'postId' = p_post_id::text))
      OR (template_type = 'season_recap' AND p_post_id IS NULL)
    );

  RETURN jsonb_build_object('sent', v_sent, 'failed', v_failed, 'remaining', v_remaining);
END;
$function$;

DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'season_recap_recipients(integer)',
    'queue_season_recap_test(integer, text, uuid)',
    'queue_season_recap_emails(integer)',
    'season_recap_send_progress(integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', fn);
  END LOOP;
END $$;

-- season_recap_recipients returns addresses: admins and the server only.
REVOKE ALL ON FUNCTION public.season_recap_recipients(integer) FROM authenticated;
