CREATE OR REPLACE FUNCTION public.genjutsu_queue_action(p_id uuid, p_user_id uuid, p_operation text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare f face_swap_jobs; p production_jobs; stamp timestamptz:=clock_timestamp();
begin
 if p_operation not in ('delete','request_delete','prioritize','unprioritize') then return jsonb_build_object('ok',false,'status',400,'error','Operação inválida.');end if;
 -- Same ordering as the prompt/video claims; protects deletion vs handoff and dispatch.
 perform pg_advisory_xact_lock(hashtext('cloudent-genjutsu-prompt-claim')::bigint);
 perform pg_advisory_xact_lock(hashtext('cloudent-runninghub-claim')::bigint);
 select * into f from face_swap_jobs where id=p_id and user_id=p_user_id for update;
 if f.id is null or f.meta->>'pipeline_version' is distinct from '2' or f.meta->'video_workflow'->>'key' is distinct from 'genjutsu'
 then return jsonb_build_object('ok',false,'status',404,'error','Vídeo não encontrado.');end if;
 select * into p from production_jobs where id=f.production_job_id and user_id=p_user_id for update;
 if p_operation='delete' and f.hidden_at is not null then return jsonb_build_object('ok',true,'already_deleted',true);end if;
 if f.hidden_at is not null then return jsonb_build_object('ok',false,'status',409,'error','Vídeo excluído.');end if;
 if p.id is not null and p.meta->>'workflow_key' is distinct from 'genjutsu' then raise exception 'Workflow inválido';end if;
 -- Soft-delete the card immediately, without deleting files or interrupting provider reconciliation.
 if p_operation='delete' then
  update production_jobs set hidden_at=coalesce(hidden_at,stamp),queue_priority_at=null,
   meta=meta||jsonb_build_object('deleted_at',stamp,'auto_retry_disabled',true,'soft_deleted_while_active',status in ('queued','running') or meta->>'pipeline_dispatch_uncertain'='true'),
   updated_at=stamp
   where id=p.id and user_id=p_user_id;
  update face_swap_jobs set hidden_at=coalesce(hidden_at,stamp),queue_priority_at=null,
   meta=meta||jsonb_build_object('deleted_at',stamp),updated_at=stamp
   where id=f.id and user_id=p_user_id;
  insert into activity_logs(level,event_type,message,meta)
   values('info','genjutsu_queue_delete','GENJUTSU 0: card removido da lista; arquivos e reconciliação preservados',
    jsonb_build_object('job_id',f.id,'user_id',p_user_id,'provider_task_preserved',f.runninghub_task_id is not null or (p.id is not null and p.status in ('queued','running'))));
  return jsonb_build_object('ok',true,'hidden',true,'files_preserved',true);
 end if;
 if p_operation in ('prioritize','unprioritize') then
  if p.id is not null and ((p.locked_at>now()-interval '2 minutes') or p.status<>'motion_waiting' or p.runninghub_task_id is not null or p.result_video_id is not null or nullif(p.meta->>'pipeline_dispatch_intent','') is not null)
   or p.id is null and (f.status<>'waiting' or f.runninghub_task_id is not null or nullif(f.meta->>'dispatch_intent','') is not null)
  then return jsonb_build_object('ok',false,'status',409,'error','Só vídeos pendentes podem ser priorizados.');end if;
  update face_swap_jobs set queue_priority_at=case when p_operation='prioritize' then stamp else null end,updated_at=stamp where id=f.id;
  update production_jobs set queue_priority_at=case when p_operation='prioritize' then stamp else null end,updated_at=stamp where id=p.id;
 else
  -- Known terminal receipt is required for remote work, including failed/uncertain creates.
  if p.id is not null and (p.status in ('queued','running') or p.meta->>'provider_task_pending'='true' or p.meta->>'pipeline_dispatch_uncertain'='true'
    or p.runninghub_task_id is not null and p.status not in ('ready','cancelled') and coalesce(p.meta->>'provider_status','') not in ('SUCCESS','FAILED','CANCELLED','CANCEL'))
  or f.runninghub_task_id is not null and f.status in ('uploading','queued','running')
  then
   if p_operation='request_delete' then
    update production_jobs set meta=meta||jsonb_build_object('delete_requested_at',stamp),updated_at=stamp where id=p.id;
    update face_swap_jobs set meta=meta||jsonb_build_object('delete_requested_at',stamp),updated_at=stamp where id=f.id;
    return jsonb_build_object('ok',true,'confirmation_pending',true);
   end if;
   return jsonb_build_object('ok',false,'reason','remote_active','status',409,'error','Confirme o encerramento da tarefa remota antes de excluir.');
  end if;
  if (p.locked_at>now()-interval '10 minutes') or (f.locked_at>now()-interval '10 minutes')
    or p.status='uploading' or f.status in ('uploading','queued','running')
    or p.runninghub_task_id is null and nullif(p.meta->>'pipeline_dispatch_intent','') is not null
    or f.meta->>'dispatch_uncertain'='true'
  then return jsonb_build_object('ok',false,'status',409,'error','Envio ou atualização em andamento. Aguarde a confirmação antes de excluir.');end if;
  update production_jobs set hidden_at=stamp,status=case when status='motion_waiting' then 'cancelled' else status end,
    locked_at=null,locked_by=null,queue_priority_at=null,meta=meta||jsonb_build_object('deleted_at',stamp,'auto_retry_disabled',true),updated_at=stamp where id=p.id;
  update face_swap_jobs set hidden_at=stamp,status=case when status='waiting' then 'cancelled' else status end,
    locked_at=null,locked_by=null,queue_priority_at=null,meta=meta||jsonb_build_object('deleted_at',stamp),updated_at=stamp where id=f.id;
 end if;
 insert into activity_logs(level,event_type,message,meta) values('info','genjutsu_queue_'||p_operation,'GENJUTSU 0: '||p_operation,jsonb_build_object('job_id',f.id,'user_id',p_user_id));
 return jsonb_build_object('ok',true,'prioritized',p_operation='prioritize');
end $function$
;
