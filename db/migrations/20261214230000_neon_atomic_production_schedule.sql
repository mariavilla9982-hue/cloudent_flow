CREATE OR REPLACE FUNCTION public.neon_schedule_production_result(
  p_job uuid,
  p_owner uuid,
  p_workspace uuid,
  p_account uuid,
  p_at timestamptz,
  p_caption text,
  p_mode text,
  p_strategy text
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  source_job public.production_jobs;
  existing_schedule public.schedules;
  planned public.schedules;
  queue_id uuid;
BEGIN
  IF p_at IS NULL OR p_at <= now() THEN
    RETURN jsonb_build_object('status',400,'error','scheduled_at_must_be_future');
  END IF;
  IF p_mode NOT IN ('auto','manual') OR p_strategy NOT IN ('stable','tested','test','strong','manual') THEN
    RETURN jsonb_build_object('status',400,'error','schedule_fields_invalid');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.platform_accounts
    WHERE id=p_account AND workspace_id=p_workspace
      AND platform='instagram' AND enabled
  ) THEN
    RETURN jsonb_build_object('status',409,'error','instagram_account_not_connected');
  END IF;

  SELECT * INTO source_job
  FROM public.production_jobs
  WHERE id=p_job AND user_id=p_owner AND hidden_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status',404,'error','production_job_not_found');
  END IF;
  IF source_job.status <> 'ready' OR source_job.result_video_id IS NULL THEN
    RETURN jsonb_build_object('status',409,'error','production_job_not_ready');
  END IF;
  IF source_job.meta->>'workflow_key'='genjutsu'
     AND source_job.meta->>'workflow_id'='2124648844280733698' THEN
    RETURN jsonb_build_object('status',409,'error','production_job_requires_genjutsu_scheduler');
  END IF;

  SELECT * INTO existing_schedule
  FROM public.schedules
  WHERE video_id=source_job.result_video_id AND status <> 'cancelled'
  ORDER BY created_at ASC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status',409,'error','production_already_scheduled',
      'schedule',to_jsonb(existing_schedule)
    );
  END IF;

  UPDATE public.videos
  SET caption=left(coalesce(p_caption,''),2200),
      status='scheduled',
      platform='instagram',
      platform_account_id=p_account,
      updated_at=now()
  WHERE id=source_job.result_video_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status',409,'error','production_result_video_not_found');
  END IF;

  INSERT INTO public.schedules(
    video_id,scheduled_at,status,smart_mode,smart_strategy,
    smart_strategy_locked,platform,platform_account_id
  ) VALUES (
    source_job.result_video_id,p_at,'scheduled',p_mode,p_strategy,
    p_mode <> 'auto','instagram',p_account
  )
  RETURNING * INTO planned;

  INSERT INTO public.job_queue(
    job_type,platform,platform_account_id,schedule_id,run_at,payload
  ) VALUES (
    'publish_reel','instagram',p_account,planned.id,p_at,
    jsonb_build_object('schedule_id',planned.id::text,'production_job_id',p_job::text)
  )
  RETURNING id INTO queue_id;

  UPDATE public.production_jobs
  SET meta=coalesce(meta,'{}'::jsonb) || jsonb_build_object(
        'scheduled',true,
        'schedule_id',planned.id::text,
        'scheduled_at',p_at,
        'platform_account_id',p_account
      ),
      hidden_at=now(),
      updated_at=now()
  WHERE id=p_job AND user_id=p_owner;

  IF NOT FOUND OR queue_id IS NULL THEN
    RAISE EXCEPTION 'production_schedule_atomic_commit_failed';
  END IF;

  RETURN jsonb_build_object('ok',true,'schedule',to_jsonb(planned));
END
$$;

REVOKE ALL ON FUNCTION public.neon_schedule_production_result(uuid,uuid,uuid,uuid,timestamptz,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.neon_schedule_production_result(uuid,uuid,uuid,uuid,timestamptz,text,text,text) TO cloudent_core_api;
