-- =============================================================================
-- 268_recap_drain_resend_fix.sql
--
-- The recap drain re-sent every email it sent, once a minute, for ever.
--
-- send_pending_recap picked its batch with FOR UPDATE SKIP LOCKED and then
-- called the send-email Edge Function for each job while still holding those
-- row locks. send-email sends the email and then marks the job 'sent' from its
-- own connection. That UPDATE waited on the drain's lock, the drain waited on
-- send-email's answer, and after eight seconds the UPDATE gave up on its lock
-- timeout. send-email does not check that result, so it answered 200, the drain
-- counted the job as sent, and the row was still 'pending' for the next run.
--
-- It was found on the first season recap test: one test email, delivered at
-- 03:18:30 and again at 03:19:00 UTC on 2026-11-30, each call taking 8.8
-- seconds, until the job was cancelled by hand. The weekly recap has used this
-- drain since migration 203 and has the same fault; it had only ever sent a
-- test, which goes by a different path. A real send would have mailed every
-- recipient again each minute.
--
-- Two changes:
--   1. No row locks across the call. Two drains are kept off the same job by a
--      per-job advisory lock, which does not touch the row, so send-email's
--      UPDATE goes straight through.
--   2. The drain marks the job sent itself after a 2xx, if it is somehow still
--      pending. A delivered email can then never be picked up again, whatever
--      happens to the function's own bookkeeping.
-- =============================================================================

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
    -- Deliberately not FOR UPDATE: see the header.
    SELECT id FROM public.email_jobs
    WHERE status = 'pending'
      AND scheduled_for <= now()
      AND (
        (template_type = 'weekly_recap' AND (p_post_id IS NULL OR payload->>'postId' = p_post_id::text))
        OR (template_type = 'season_recap' AND p_post_id IS NULL)
      )
    ORDER BY created_at
    LIMIT p_batch
  LOOP
    -- Another drain has this job in hand (the cron and an admin's send loop can overlap).
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('recap-job:' || j.id::text, 0));
    -- The list above may be older than another drain's work on it.
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.email_jobs WHERE id = j.id AND status = 'pending');

    BEGIN
      SELECT * INTO resp FROM http((
        'POST', url,
        ARRAY[http_header('Authorization', 'Bearer ' || tok)],
        'application/json',
        jsonb_build_object('jobId', j.id)::text
      )::http_request);

      IF resp.status BETWEEN 200 AND 299 THEN
        -- send-email has normally done this already. If it has not, do it here:
        -- an email that went out must never be left looking unsent.
        UPDATE public.email_jobs
          SET status = 'sent', sent_at = COALESCE(sent_at, now()),
              attempts = GREATEST(attempts, 1), send_token = NULL, updated_at = now()
          WHERE id = j.id AND status = 'pending';
        v_sent := v_sent + 1;
      ELSE
        UPDATE public.email_jobs
          SET status = 'failed', error_message = left(resp.content, 300),
              attempts = attempts + 1, updated_at = now()
          WHERE id = j.id AND status = 'pending';
        v_failed := v_failed + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.email_jobs
        SET status = 'failed', error_message = SQLERRM,
            attempts = attempts + 1, updated_at = now()
        WHERE id = j.id AND status = 'pending';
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
