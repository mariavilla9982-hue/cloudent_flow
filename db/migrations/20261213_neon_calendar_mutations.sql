CREATE OR REPLACE FUNCTION public.neon_calendar_mutate(
  p_id uuid, p_workspace uuid, p_patch jsonb, p_cancel boolean
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  current_schedule public.schedules;
  changed public.schedules;
  requested_time timestamptz;
  requested_status text;
BEGIN
  SELECT s.* INTO current_schedule
  FROM public.schedules s
  JOIN public.platform_accounts a ON a.id = s.platform_account_id
  WHERE s.id = p_id AND s.platform = 'instagram' AND a.workspace_id = p_workspace
  FOR UPDATE OF s;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status',404,'error','schedule_not_found');
  END IF;
  IF p_cancel AND current_schedule.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok',true);
  END IF;
  IF current_schedule.status IN ('processing','published','cancelled') OR current_schedule.instagram_media_id IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM public.job_queue q
      WHERE q.schedule_id = p_id AND q.job_type = 'publish_reel'
        AND (q.status IN ('running','done') OR q.payload->>'publish_started_at' IS NOT NULL OR q.payload->>'instagram_media_id' IS NOT NULL)
    )
  THEN
    RETURN jsonb_build_object('status',409,'error','schedule_already_publishing');
  END IF;

  IF p_cancel THEN
    UPDATE public.schedules SET status = 'cancelled', updated_at = now() WHERE id = p_id;
    UPDATE public.job_queue SET status = 'cancelled', locked_at = NULL, locked_by = NULL, updated_at = now()
    WHERE schedule_id = p_id AND job_type = 'publish_reel' AND status IN ('pending','failed');
    RETURN jsonb_build_object('ok',true);
  END IF;

  IF p_patch ? 'platform_account_id' AND p_patch->>'platform_account_id' IS DISTINCT FROM current_schedule.platform_account_id::text THEN
    RETURN jsonb_build_object('status',409,'error','schedule_account_mismatch');
  END IF;
  requested_time := coalesce((p_patch->>'scheduled_at')::timestamptz, current_schedule.scheduled_at);
  requested_status := coalesce(p_patch->>'status', current_schedule.status);
  IF requested_time IS DISTINCT FROM current_schedule.scheduled_at AND requested_time <= now() THEN
    RETURN jsonb_build_object('status',400,'error','scheduled_at_must_be_future');
  END IF;
  IF requested_status NOT IN ('scheduled','queued','failed') THEN
    RETURN jsonb_build_object('status',400,'error','schedule_status_invalid');
  END IF;

  UPDATE public.schedules
  SET scheduled_at = requested_time,
      status = requested_status,
      smart_mode = coalesce(p_patch->>'smart_mode', smart_mode),
      smart_strategy = coalesce(p_patch->>'smart_strategy', smart_strategy),
      smart_strategy_locked = coalesce((p_patch->>'smart_strategy_locked')::boolean, smart_strategy_locked),
      last_error = CASE WHEN p_patch ? 'last_error' THEN p_patch->>'last_error' ELSE last_error END,
      updated_at = now()
  WHERE id = p_id RETURNING * INTO changed;

  IF p_patch ? 'caption' AND changed.instagram_calendar_caption IS NULL THEN
    UPDATE public.videos SET caption = left(p_patch->>'caption',2200), updated_at = now()
    WHERE id = changed.video_id;
  END IF;

  IF requested_time IS DISTINCT FROM current_schedule.scheduled_at
    OR requested_status IS DISTINCT FROM current_schedule.status
  THEN
    UPDATE public.job_queue SET status = 'cancelled', updated_at = now()
    WHERE schedule_id = p_id AND job_type = 'publish_reel' AND status IN ('pending','failed');
    IF requested_status IN ('scheduled','queued') THEN
      INSERT INTO public.job_queue(job_type,platform,platform_account_id,schedule_id,run_at,payload)
      VALUES ('publish_reel',changed.platform,changed.platform_account_id,p_id,requested_time,
              jsonb_build_object('schedule_id',p_id::text));
    END IF;
  END IF;

  RETURN jsonb_build_object('ok',true,'schedule',to_jsonb(changed));
END
$$;

REVOKE ALL ON FUNCTION public.neon_calendar_mutate(uuid,uuid,jsonb,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.neon_calendar_mutate(uuid,uuid,jsonb,boolean) TO cloudent_core_api;
GRANT EXECUTE ON FUNCTION public.pick_instagram_calendar_caption() TO cloudent_core_api;
GRANT EXECUTE ON FUNCTION public.is_instagram_calendar_caption(text) TO cloudent_core_api;

CREATE OR REPLACE FUNCTION public.neon_calendar_complete_upload(
  p_owner uuid, p_workspace uuid, p_account uuid, p_path text, p_at timestamptz,
  p_file text, p_mime text, p_size bigint, p_caption text, p_mode text, p_strategy text
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  media public.videos;
  planned public.schedules;
BEGIN
  IF p_path IS NULL OR strpos(p_path, p_owner::text || '/uploads/') <> 1
    OR strpos(p_path,'..') > 0 OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 1073741824
    OR p_mime NOT LIKE 'video/%'
  THEN
    RETURN jsonb_build_object('status',400,'error','video_invalid');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_accounts
    WHERE id = p_account AND workspace_id = p_workspace AND platform = 'instagram' AND enabled)
  THEN
    RETURN jsonb_build_object('status',409,'error','instagram_account_not_connected');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('neon.calendar-upload:' || p_path,0));
  SELECT * INTO media FROM public.videos WHERE storage_path = p_path ORDER BY created_at LIMIT 1;
  IF FOUND THEN
    IF media.platform_account_id IS DISTINCT FROM p_account THEN
      RETURN jsonb_build_object('status',409,'error','schedule_account_mismatch');
    END IF;
    SELECT * INTO planned FROM public.schedules WHERE video_id = media.id ORDER BY created_at LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status',409,'error','upload_already_registered');
    END IF;
    RETURN jsonb_build_object('ok',true,'already_completed',true,'video',to_jsonb(media),'schedule',to_jsonb(planned));
  END IF;

  IF p_at IS NULL OR p_at <= now() THEN
    RETURN jsonb_build_object('status',400,'error','scheduled_at_must_be_future');
  END IF;
  INSERT INTO public.videos (
    storage_path,file_name,mime_type,size_bytes,caption,status,platform,platform_account_id,
    cover_offset_ms,cover_strategy,storage_provider,media_clean_status,media_clean_report
  ) VALUES (
    p_path,p_file,p_mime,p_size,p_caption,'scheduled','instagram',p_account,
    3500,'auto_after_3s','r2','skipped',
    '{"status":"skipped","reason":"metadata_cleaner_unavailable_on_neon","original_preserved":true}'::jsonb
  ) RETURNING * INTO media;
  INSERT INTO public.schedules (
    video_id,scheduled_at,status,smart_mode,smart_strategy,smart_strategy_locked,platform,platform_account_id
  ) VALUES (media.id,p_at,'scheduled',p_mode,p_strategy,p_mode <> 'auto','instagram',p_account)
  RETURNING * INTO planned;

  INSERT INTO public.job_queue(job_type,platform,platform_account_id,schedule_id,run_at,payload)
  VALUES ('publish_reel','instagram',p_account,planned.id,p_at,jsonb_build_object('schedule_id',planned.id::text))
  ON CONFLICT (schedule_id,job_type) WHERE schedule_id IS NOT NULL AND status IN ('pending','running') DO NOTHING;

  RETURN jsonb_build_object('ok',true,'video',to_jsonb(media),'schedule',to_jsonb(planned));
END
$$;

REVOKE ALL ON FUNCTION public.neon_calendar_complete_upload(uuid,uuid,uuid,text,timestamptz,text,text,bigint,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.neon_calendar_complete_upload(uuid,uuid,uuid,text,timestamptz,text,text,bigint,text,text,text) TO cloudent_core_api;
GRANT EXECUTE ON FUNCTION public.schedule_genjutsu_result(uuid,uuid,uuid,timestamptz,text) TO cloudent_core_api;
GRANT EXECUTE ON FUNCTION public.genjutsu_queue_action(uuid,uuid,text) TO cloudent_core_api;
