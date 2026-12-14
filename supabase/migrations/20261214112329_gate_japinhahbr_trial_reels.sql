-- Japinha's Trials require both a fresh follower count and explicit confirmation that Instagram shows Trial.
create or replace function public.instagram_trial_block_reason(p_account_id text, p_trial_at timestamptz default null)
returns text
language sql
stable
set search_path = ''
as $function$
  select case
    when a.id is null and p_account_id = 'baab42af-479d-4501-88d6-598be5c4e768' then 'instagram_account_unavailable'
    when a.id is null then null
    when not a.enabled then 'instagram_account_unavailable'
    when f.followers_count is null or f.last_checked_at is null
      or f.last_checked_at < now() - interval '48 hours' then 'trial_follower_count_unavailable'
    when f.followers_count < 200 then 'trial_minimum_200_followers'
    when (c.value->>'instagram_account_id') is distinct from a.external_account_id
      or jsonb_typeof(c.value->'confirmed_epoch') is distinct from 'number' then 'trial_instagram_confirmation_required'
    when p_trial_at is not null
      and extract(epoch from p_trial_at) < (c.value->>'confirmed_epoch')::numeric then 'trial_predates_confirmation'
    else null
  end
  from (values (p_account_id)) as requested(account_id)
  left join public.platform_accounts a
    on a.id::text = requested.account_id and a.platform = 'instagram'
    and (a.id = 'baab42af-479d-4501-88d6-598be5c4e768'::uuid
      or lower(ltrim(coalesce(a.config->>'username', a.account_label), '@')) = 'japinhahbr')
  left join public.instagram_follower_state f on f.account_id = a.external_account_id
  left join public.app_settings c on c.key = 'japinhahbr_trial_confirmation'
$function$;

revoke all on function public.instagram_trial_block_reason(text, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_trial_block_reason(text, timestamptz) to service_role;

CREATE OR REPLACE FUNCTION public.claim_due_trial_reels(p_worker text, p_limit integer DEFAULT 3)
 RETURNS TABLE(id uuid, user_id uuid, storage_path text, storage_provider text, file_name text, caption text, scheduled_at timestamp with time zone, status text, container_id text, attempt_count integer, max_attempts integer, graduation_strategy text, meta jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  return query
  with candidates as (
    select r.id
    from public.reel_test_publications r
    left join public.schedules s on s.id::text =
      coalesce(r.linked_schedule_id::text, nullif(r.meta->>'linked_schedule_id', ''))
    where r.is_trial=true
      and public.instagram_trial_block_reason(s.platform_account_id::text, r.scheduled_at) is null
      and public.instagram_trial_block_reason(
        coalesce(nullif(r.meta->>'platform_account_id', ''), s.platform_account_id::text,
          case when r.linked_schedule_id is null and nullif(r.meta->>'linked_schedule_id', '') is null then (
            select a.id::text from public.platform_accounts a
              join public.integrations i on i.external_account_id = a.external_account_id
             where i.provider = 'instagram' and a.platform = 'instagram'
             order by a.created_at, a.id limit 1
          ) end),
        r.scheduled_at
      ) is null
      and r.hidden_at is null
      and r.status in ('scheduled','processing','container_created')
      and (r.container_id is not null or r.attempt_count < r.max_attempts)
      and (
        coalesce((select (value->>'enabled')::boolean from public.app_settings where key='media_cleaner'),true)=false
        or r.media_clean_status in ('ready','skipped','legacy')
      )
      and coalesce(r.next_attempt_at,r.scheduled_at,r.created_at) <= now()
      and (r.locked_at is null or r.locked_at < now()-interval '10 minutes')
    order by coalesce(r.next_attempt_at,r.scheduled_at,r.created_at) asc
    for update of r skip locked
    limit greatest(1,least(coalesce(p_limit,3),10))
  ),
  claimed as (
    update public.reel_test_publications r
    set status='processing',
        attempt_count=r.attempt_count+case when r.container_id is null then 1 else 0 end,
        locked_at=now(),
        locked_by=p_worker,
        last_error=null,
        updated_at=now()
    from candidates c
    where r.id=c.id
    returning r.*
  )
  select
    c.id,c.user_id,c.storage_path,coalesce(c.storage_provider,'supabase'),c.file_name,c.caption,c.scheduled_at,c.status,
    c.container_id,c.attempt_count,c.max_attempts,c.graduation_strategy,c.meta
  from claimed c;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_calendar_trial_video(p_schedule_id uuid, p_video_id uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare s public.schedules%rowtype; v public.videos%rowtype; t public.reel_test_publications%rowtype; workspace uuid; trial_block text;
begin
 select workspace_id into workspace from app_members where user_id=p_actor and enabled and role='admin';
 if workspace is null then raise exception 'forbidden'; end if;
 select * into s from schedules where id=p_schedule_id for update;
 if not found or s.platform<>'instagram' or not exists(select 1 from platform_accounts where id=s.platform_account_id and workspace_id=workspace and platform='instagram' and enabled) then raise exception 'schedule_account_unavailable'; end if;
 trial_block := public.instagram_trial_block_reason(s.platform_account_id::text);
 if trial_block is not null then raise exception '%', trial_block; end if;
 if exists (select 1 from instagram_scale_links where child_id=s.platform_account_id) then
   raise exception 'instagram_scale_trial_unavailable';
 end if;
 if s.status not in ('scheduled','queued') or s.scheduled_at<=now() then raise exception 'schedule_already_started'; end if;
 select * into t from reel_test_publications where linked_schedule_id=s.id and trial_kind='prepost' for update;
 if found and (t.status not in ('scheduled','failed','uploaded') or t.container_id is not null or t.instagram_media_id is not null or t.locked_at is not null) then raise exception 'trial_already_started'; end if;
 if p_video_id is not null then
   select * into v from videos where id=p_video_id for share;
   if not found or v.storage_deleted_at is not null or v.storage_provider<>'r2' or v.platform<>'instagram' then raise exception 'trial_video_unavailable'; end if;
   if v.platform_account_id is not null and v.platform_account_id<>s.platform_account_id then raise exception 'trial_video_account_mismatch'; end if;
   if not exists(select 1 from production_jobs where result_video_id=v.id and status='ready' and user_id=p_actor) then raise exception 'ready_production_video_required'; end if;
 end if;
 update schedules set trial_video_id=p_video_id where id=s.id;
 return jsonb_build_object('ok',true,'schedule_id',s.id,'trial_video_id',p_video_id);
end $function$;
