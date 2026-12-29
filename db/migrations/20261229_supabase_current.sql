create schema if not exists cloudent_private;
create table if not exists cloudent_private.api_credentials (
  credential_key text primary key,
  provider text not null,
  account_label text not null default '',
  ciphertext text not null,
  nonce text not null,
  auth_tag text not null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create table if not exists public.neon_character_sheets (
  id uuid primary key,
  user_id uuid not null,
  character_key text not null check (character_key in ('jujuh','sahry_japah','sahry_gravida','luma')),
  label text not null check (length(label) between 1 and 100),
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  storage_path text not null unique,
  replaces_id uuid,
  sha256 text,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  archived_at timestamptz,
  check (storage_path like user_id::text || '/character-sheets/' || id::text || '/%'),
  check (confirmed_at is null or sha256 ~ '^[a-f0-9]{64}$')
);
create index if not exists neon_character_sheets_owner_idx on public.neon_character_sheets(user_id,character_key,created_at) where archived_at is null;
alter table public.neon_character_sheets enable row level security;
revoke all on public.neon_character_sheets from public,anon,authenticated;
CREATE OR REPLACE FUNCTION public.instagram_calendar_auto_caption_disabled(p_account uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.platform_accounts
    WHERE id = p_account AND platform = 'instagram'
      AND config->'calendar_auto_captions' = 'false'::jsonb
  );
$$;
REVOKE ALL ON FUNCTION public.instagram_calendar_auto_caption_disabled(uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.neon_calendar_mutate(p_id uuid, p_workspace uuid, p_patch jsonb, p_cancel boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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

  IF p_patch ? 'caption' AND public.instagram_calendar_auto_caption_disabled(changed.platform_account_id) THEN
    UPDATE public.schedules
    SET instagram_calendar_caption = NULL,
        instagram_scale_caption = left(coalesce(p_patch->>'caption',''),2200)
    WHERE id = changed.id RETURNING * INTO changed;
  ELSIF p_patch ? 'caption' AND changed.instagram_calendar_caption IS NULL THEN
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
$function$;

CREATE OR REPLACE FUNCTION public.neon_calendar_complete_upload(p_owner uuid, p_workspace uuid, p_account uuid, p_path text, p_at timestamp with time zone, p_file text, p_mime text, p_size bigint, p_caption text, p_mode text, p_strategy text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
    video_id,scheduled_at,status,smart_mode,smart_strategy,smart_strategy_locked,platform,platform_account_id,instagram_scale_caption
  ) VALUES (media.id,p_at,'scheduled',p_mode,p_strategy,p_mode <> 'auto','instagram',p_account,
    CASE WHEN public.instagram_calendar_auto_caption_disabled(p_account) THEN left(coalesce(p_caption,''),2200) END)
  RETURNING * INTO planned;

  INSERT INTO public.job_queue(job_type,platform,platform_account_id,schedule_id,run_at,payload)
  VALUES ('publish_reel','instagram',p_account,planned.id,p_at,jsonb_build_object('schedule_id',planned.id::text))
  ON CONFLICT (schedule_id,job_type) WHERE schedule_id IS NOT NULL AND status IN ('pending','running') DO NOTHING;

  RETURN jsonb_build_object('ok',true,'video',to_jsonb(media),'schedule',to_jsonb(planned));
END
$function$;

CREATE OR REPLACE FUNCTION public.cf_schedule_vyssea(p_id uuid, p_user_id uuid, p_account_id uuid, p_at timestamp with time zone, p_caption text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare p production_jobs; s schedules; stamp timestamptz:=clock_timestamp();
begin
 select * into p from production_jobs where id=p_id and user_id=p_user_id for update;
 if p.id is null or p.hidden_at is not null or p.meta->>'workflow_key' is distinct from 'genjutsu' or p.meta->>'workflow_id' is distinct from '2137936995351973889'
 then return jsonb_build_object('ok',false,'status',404,'error','Vídeo não encontrado.');end if;
 if p.status<>'ready' or p.result_video_id is null then return jsonb_build_object('ok',false,'status',409,'error','O vídeo ainda não está concluído.');end if;
 if p_at<=now() then return jsonb_build_object('ok',false,'status',400,'error','Escolha um horário futuro.');end if;
 -- API resolves account access first. Also require enabled Instagram account inside the transaction.
 if not exists(select 1 from platform_accounts where id=p_account_id and platform='instagram' and enabled)
 then return jsonb_build_object('ok',false,'status',409,'error','Escolha uma conta Instagram conectada.');end if;
 perform 1 from videos where id=p.result_video_id for update;
 select * into s from schedules where video_id=p.result_video_id and status<>'cancelled' order by created_at limit 1;
 if s.id is not null then return jsonb_build_object('ok',true,'already_scheduled',true,'schedule',to_jsonb(s));end if;
 update videos set caption=p_caption,status='scheduled',platform='instagram',platform_account_id=p_account_id where id=p.result_video_id;
 insert into schedules(video_id,scheduled_at,status,smart_mode,smart_strategy,smart_strategy_locked,platform,platform_account_id,instagram_scale_caption)
 values(p.result_video_id,p_at,'scheduled','manual','manual',true,'instagram',p_account_id,
   case when public.instagram_calendar_auto_caption_disabled(p_account_id) then left(coalesce(p_caption,''),2200) end) returning * into s;
 insert into job_queue(job_type,platform,platform_account_id,schedule_id,run_at,payload)
 values('publish_reel','instagram',p_account_id,s.id,p_at,jsonb_build_object('schedule_id',s.id,'production_job_id',p.id));
 update production_jobs set meta=meta||jsonb_build_object('scheduled',true,'schedule_id',s.id,'scheduled_at',p_at,'platform_account_id',p_account_id),updated_at=stamp where id=p.id;
 insert into activity_logs(level,event_type,message,meta) values('info','production_result_scheduled','GENJUTSU 0 adicionado ao calendário',jsonb_build_object('production_job_id',p.id,'schedule_id',s.id));
 return jsonb_build_object('ok',true,'schedule',to_jsonb(s));
end $function$;

revoke all on schema cloudent_private from public,anon,authenticated;
revoke all on cloudent_private.api_credentials from public,anon,authenticated;
revoke all on function public.neon_calendar_mutate(uuid,uuid,jsonb,boolean),public.neon_calendar_complete_upload(uuid,uuid,uuid,text,timestamptz,text,text,bigint,text,text,text),public.cf_schedule_vyssea(uuid,uuid,uuid,timestamptz,text),public.instagram_calendar_auto_caption_disabled(uuid) from public,anon,authenticated;
select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'cf_current_master') where not exists (select from vault.secrets where name='cf_current_master');
select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'cf_current_cron') where not exists (select from vault.secrets where name='cf_current_cron');
