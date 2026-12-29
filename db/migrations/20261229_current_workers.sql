insert into public.app_settings(key,value,updated_at)
values ('neon_instagram_agenda',jsonb_build_object('enabled',true,'starts_at',now()),now()),
       ('vyssea_queue_config','{"paused":false}'::jsonb,now())
on conflict(key) do nothing;

create or replace function cloudent_private.current_dispatch() returns void
language plpgsql security invoker set search_path='' as $$
declare
 secret text;
 target text;
 cutoff timestamptz;
 todo text[]:=array[]::text[];
begin
 select (value->>'starts_at')::timestamptz into cutoff from public.app_settings where key='neon_instagram_agenda' and value->>'enabled'='true';
 if exists(select from cloudent_private.api_credentials where credential_key='runninghub_api_key' and account_label<>'needs_update') then
  if exists(select from public.production_jobs where hidden_at is null and (meta->>'neon_genjutsu'='true' or meta->>'neon_motion_v7'='true') and status in ('motion_waiting','uploading','queued','running') and next_attempt_at<=now() and (locked_at is null or locked_at<now()-interval '10 minutes')) then todo:=array_append(todo,'video');end if;
  if exists(select from public.face_swap_jobs where hidden_at is null and meta->>'neon_photo'='true' and status in ('waiting','uploading','queued','running') and next_attempt_at<=now()) then todo:=array_append(todo,'photo');end if;
 end if;
 if cutoff is not null and exists(select from public.platform_accounts where platform='instagram' and enabled and config->>'token_storage'='neon_encrypted_vault') then
  if exists(select from public.schedules where created_at>=cutoff and scheduled_at between greatest(cutoff,now()-interval '1 hour') and now() and status in ('scheduled','queued','processing') and platform='instagram') then todo:=array_append(todo,'agenda');end if;
  if exists(select from public.reel_test_publications where created_at>=cutoff and scheduled_at<=now()+interval '45 minutes' and status in ('scheduled','processing','container_created','ready') and hidden_at is null) then todo:=array_append(todo,'trials');end if;
  if extract(minute from now())::int%30=0 then todo:=array_append(todo,'metrics');end if;
 end if;
 if cardinality(todo)=0 then return; end if;
 select decrypted_secret into secret from vault.decrypted_secrets where name='cf_current_cron';
 foreach target in array todo loop
  perform net.http_post(url:='https://iubzjfidmxfjvvonusos.supabase.co/functions/v1/cloudent-current?internal='||target,headers:=jsonb_build_object('Content-Type','application/json','x-cf-cron',secret),body:='{}',timeout_milliseconds:=125000);
 end loop;
end $$;
revoke all on function cloudent_private.current_dispatch() from public,anon,authenticated;
select cloudent_private.current_dispatch();
select cron.schedule('cloudent-current-queue','* * * * *','select cloudent_private.current_dispatch()');
