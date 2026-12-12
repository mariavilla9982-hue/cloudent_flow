import { neon } from "@neondatabase/serverless";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { supabaseConfig } from "../lib/supabase-config.js";
import { OWNER_ID, verifyOwnerAccessToken, clearOwnerDeviceCookie } from "../lib/owner-session.js";
import nativeLogin from "../lib/native-login.js";
import { appOrigin, sameAppOrigin } from "../lib/app-origins.js";

function send(res,status,body){
  res.statusCode=status;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.end(JSON.stringify(body));
}
function jsonBody(req){
  if(req.body && typeof req.body==="object")return req.body;
  if(typeof req.body==="string"){
    if(req.body.length>20000)throw new Error("body_too_large");
    try{return JSON.parse(req.body)}catch{return Object.fromEntries(new URLSearchParams(req.body))}
  }
  return {};
}
function neonClient(){
  const url=String(process.env.NEON_DATABASE_URL||"").trim();
  if(!url)throw new Error("neon_database_not_configured");
  return neon(url);
}
async function queryRows(sql,statement,params=[]){
  const result=await sql.query(statement,params);
  return Array.isArray(result)?result:(result?.rows||[]);
}
function safeMeta(value){
  if(Array.isArray(value))return value.map(safeMeta);
  if(!value||typeof value!=="object")return value;
  const out={};
  for(const [key,item] of Object.entries(value)){
    if(/token|secret|password|api.?key|cipher|private.?key|authorization/i.test(key))continue;
    out[key]=safeMeta(item);
  }
  return out;
}
function tokenClaims(token){
  try{
    const part=String(token||"").split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
    return JSON.parse(Buffer.from(part,"base64").toString("utf8"));
  }catch{return null}
}
function tokenExpiry(token){
  const claims=tokenClaims(token);
  return Number.isFinite(Number(claims?.exp))?new Date(Number(claims.exp)*1000).toISOString():null;
}
async function authFetch(config,path,{method="GET",token="",body}={}){
  const headers={apikey:config.key,"Content-Type":"application/json"};
  if(token)headers.Authorization="Bearer "+token;
  const response=await fetch(config.url+"/auth/v1"+path,{
    method,headers,
    body:body===undefined?undefined:JSON.stringify(body),
    cache:"no-store",
    signal:AbortSignal.timeout(12000)
  });
  let payload=null;
  try{payload=await response.json()}catch{payload={}}
  return {response,payload};
}
async function memberAccess(userId){
  if(!/^[0-9a-f-]{36}$/i.test(String(userId||"")))return null;
  const sql=neonClient();
  const rows=await queryRows(sql,
    "SELECT user_id::text, role, workspace_id::text FROM public.app_members WHERE user_id=$1::uuid AND enabled IS TRUE LIMIT 1",
    [userId]
  );
  const row=rows[0];
  if(!row||!["admin","x_user"].includes(row.role)||!row.workspace_id)return null;
  return {ok:true,user_id:row.user_id,role:row.role,workspace_id:row.workspace_id};
}
async function verifyAuthSession(config,token){
  if(!token)return {status:401,error:"invalid_session"};
  const localOwner=verifyOwnerAccessToken(token,config.url+"/auth/v1");
  if(localOwner===false)return {status:401,error:"invalid_session"};
  if(localOwner){
    if(localOwner.sub!==OWNER_ID)return {status:403,error:"forbidden"};
    let access;
    try{access=await memberAccess(OWNER_ID)}
    catch{return {status:503,error:"neon_membership_unavailable"}}
    if(!access||access.role!=="admin")return {status:403,error:"forbidden"};
    return {status:200,access:{...access,email:"",expires_at:new Date(Number(localOwner.exp)*1000).toISOString()}};
  }
  const claims=tokenClaims(token);
  if(!claims||claims.iss!==config.url+"/auth/v1"||!claims.sub)return {status:401,error:"invalid_session"};
  let upstream;
  try{upstream=await authFetch(config,"/user",{token})}
  catch{return {status:503,error:"auth_service_unavailable"}}
  if(!upstream.response.ok||!upstream.payload?.id||upstream.payload.id!==claims.sub)return {status:401,error:"invalid_session"};
  let access;
  try{access=await memberAccess(upstream.payload.id)}
  catch{return {status:503,error:"neon_membership_unavailable"}}
  if(!access)return {status:403,error:"forbidden"};
  return {status:200,access:{...access,email:upstream.payload.email||"",expires_at:tokenExpiry(token)}};
}
async function login(config,body){
  const email=typeof body.email==="string"?body.email.trim():"";
  const password=typeof body.password==="string"?body.password:"";
  if(!email||!password||email.length>320||password.length>4096)return {status:400,payload:{ok:false,error:"invalid_credentials"}};
  let upstream;
  try{
    upstream=await authFetch(config,"/token?grant_type=password",{method:"POST",body:{email,password}});
  }catch{return {status:503,payload:{ok:false,error:"auth_service_unavailable"}}}
  if(!upstream.response.ok||!upstream.payload?.access_token){
    const status=upstream.response.status;
    if(status===429)return {status:429,payload:{ok:false,error:"rate_limited"}};
    if(status===400||status===401)return {status:401,payload:{ok:false,error:"invalid_credentials"}};
    return {status:503,payload:{ok:false,error:"auth_service_unavailable"}};
  }
  const proof=await verifyAuthSession(config,upstream.payload.access_token);
  if(proof.status!==200)return {status:proof.status,payload:{ok:false,error:proof.error||"forbidden"}};
  return {status:200,payload:{ok:true,session:upstream.payload,role:proof.access.role,workspace_id:proof.access.workspace_id}};
}
function online(worker){
  return !!worker?.last_heartbeat&&new Date(worker.last_heartbeat).getTime()>Date.now()-3*60*1000;
}
function publicIntegrationConfig(raw={}){
  return {
    workflowId:String(raw.workflowId||""),
    videoNodeId:String(raw.videoNodeId||""),
    videoFieldName:String(raw.videoFieldName||"video"),
    frameNodeId:String(raw.frameNodeId||""),
    frameFieldName:String(raw.frameFieldName||"image"),
    concurrency:Number(raw.concurrency||1),
    apiKeyConfigured:(!!raw.apiKeyCipher&&raw.apiKeyConfigured!==false)||raw.vaultApiKeyConfigured===true,
    reconnectRequired:raw.apiKeyConfigured===false
  };
}
async function neonRead(req,res,config){
  const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
  const proof=await verifyAuthSession(config,token);
  if(proof.status!==200)return send(res,proof.status,{ok:false,error:proof.error});
  const access=proof.access;
  if(access.role!=="admin")return send(res,403,{ok:false,error:"forbidden"});
  const url=new URL(req.url||"/","https://cloudent.invalid");
  const resource=String(url.searchParams.get("resource")||"").trim();
  const sql=neonClient();
  try{
    if(!resource){
      const rows=await queryRows(sql,
        "SELECT count(*)::int AS schedules FROM public.schedules s JOIN public.platform_accounts a ON a.id=s.platform_account_id WHERE a.workspace_id=$1::uuid AND s.status<>'cancelled'",
        [access.workspace_id]
      );
      return send(res,200,{ok:true,service:"CloudentFlow Backend",stage:5,schedules:Number(rows[0]?.schedules||0),user:access.user_id,backend:"neon"});
    }
    if(resource==="image-pipeline-characters"){
      const characters=[
        {id:"jujuh",name:"Jujuh"},
        {id:"sahry_japah",name:"Sahry japah"},
        {id:"sahry_gravida",name:"Sahry grávida"}
      ];
      return send(res,200,{characters});
    }
    if(resource==="image-pipeline-genjutsu-models"){
      const models=[
        {key:"jujuh",name:"Jujuh",tag:"JUJUH"},
        {key:"sahry_japah",name:"Sahry Japah",tag:"SAHRY JAPAH"}
      ];
      const rows=await queryRows(sql,
        "SELECT model_key,photo_id::text FROM public.genjutsu_v3_models WHERE user_id=$1::uuid",
        [access.user_id]
      );
      return send(res,200,{models:models.map(model=>{
        const row=rows.find(item=>item.model_key===model.key);
        return {...model,photo_id:row?.photo_id||null,photo_url:null};
      })});
    }
    if(resource==="dashboard-metrics"){
      const requestedDays=Number(url.searchParams.get("days")||1);
      const days=[1,7,30,90].includes(requestedDays)?requestedDays:1;
      const accounts=await queryRows(sql,
        `SELECT a.id::text AS account_id,a.account_label,a.enabled,
          COUNT(m.instagram_media_record_id)::int AS media_count,
          COUNT(m.instagram_media_record_id) FILTER (WHERE m.media_product_type='REELS')::int AS reels,
          COUNT(m.instagram_media_record_id) FILTER (WHERE m.media_product_type='STORY')::int AS stories,
          COALESCE(SUM(m.views),0)::bigint AS views,
          COALESCE(SUM(m.reach),0)::bigint AS reach,
          COALESCE(SUM(m.likes),0)::bigint AS likes,
          COALESCE(SUM(m.comments),0)::bigint AS comments,
          COALESCE(SUM(m.shares),0)::bigint AS shares,
          COALESCE(SUM(m.saves),0)::bigint AS saves,
          MAX(m.collected_at) AS period_collected_at,
          (SELECT MAX(allm.collected_at) FROM public.latest_instagram_metrics allm WHERE allm.platform_account_id=a.id) AS last_collected_at
        FROM public.platform_accounts a
        LEFT JOIN public.latest_instagram_metrics m
          ON m.platform_account_id=a.id
          AND m.posted_at >= NOW() - ($2::int * INTERVAL '1 day')
        WHERE a.workspace_id=$1::uuid AND lower(a.platform)='instagram' AND a.external_account_id IN ('17841447116455294','17841455919963997')
        GROUP BY a.id,a.account_label,a.enabled
        ORDER BY a.created_at ASC`,
        [access.workspace_id,days]
      );
      return send(res,200,{ok:true,backend:"neon",days,accounts});
    }
    if(resource==="platform-accounts"){
      const [accounts,links,settings]=await Promise.all([
        queryRows(sql,
          "SELECT id::text,platform,external_account_id,account_label,enabled,config,created_at,updated_at FROM public.platform_accounts WHERE workspace_id=$1::uuid AND (lower(platform)<>'instagram' OR external_account_id IN ('17841447116455294','17841455919963997')) ORDER BY created_at ASC",
          [access.workspace_id]),
        queryRows(sql,
          "SELECT mother_id::text,child_id::text,position,sync_enabled FROM public.instagram_scale_links"),
        queryRows(sql,
          "SELECT value FROM public.app_settings WHERE key='instagram_scale_pilot' LIMIT 1")
      ]);
      const childLinks=new Map(links.map(link=>[link.child_id,link]));
      const pilot=settings[0]?.value||{};
      const result=accounts.map(row=>{
        const config=row.config||{};
        const link=childLinks.get(row.id)||null;
        const times=Array.isArray(config.calendar_policy?.times)
          ?config.calendar_policy.times.filter(t=>typeof t==="string"&&/^([01]\d|2[0-3]):[0-5]\d$/.test(t))
          :[];
        return {
          id:row.id,platform:row.platform,external_account_id:row.external_account_id,
          account_label:row.account_label,enabled:!!row.enabled,
          config:{
            status:config.status||null,api_mode:config.api_mode||null,account_type:config.account_type||null,
            scale_role:pilot.mother_id===row.id?"mother":link?"child":null,
            scale_link:link,
            calendar_policy:config.calendar_policy?.enabled===true&&config.calendar_policy?.locked===true
              ?{enabled:true,locked:true,timezone:config.calendar_policy.timezone||"America/Sao_Paulo",times}:null
          },
          created_at:row.created_at,updated_at:row.updated_at
        };
      });
      return send(res,200,result);
    }
    if(resource==="queue"){
      const compact=url.searchParams.get("compact")==="1";
      const from=String(url.searchParams.get("from")||"");
      const fromValue=from&&Number.isFinite(Date.parse(from))?new Date(from).toISOString():null;
      const rows=await queryRows(sql,
        `SELECT s.id::text,s.created_at,s.video_id::text,s.trial_video_id::text,s.scheduled_at,s.status,
          s.smart_mode,s.smart_strategy,s.smart_strategy_locked,s.platform,s.platform_account_id::text,
          s.published_at,s.attempt_count,s.last_error,s.instagram_media_id,
          s.instagram_calendar_caption,s.instagram_scale_caption,
          v.id::text AS joined_video_id,v.file_name AS video_file_name,
          v.caption AS video_caption,v.storage_path AS video_storage_path,v.storage_provider AS video_storage_provider,
          v.thumbnail_storage_path AS video_thumbnail_storage_path,v.size_bytes AS video_size_bytes,
          v.mime_type AS video_mime_type,v.platform AS video_platform,v.duration_seconds AS video_duration_seconds,
          v.cover_offset_ms AS video_cover_offset_ms,v.cover_strategy AS video_cover_strategy
        FROM public.schedules s
        JOIN public.platform_accounts a ON a.id=s.platform_account_id AND a.workspace_id=$1::uuid
        LEFT JOIN public.videos v ON v.id=s.video_id
        WHERE s.status<>'cancelled' AND ($2::timestamptz IS NULL OR s.scheduled_at >= $2::timestamptz)
        ORDER BY s.scheduled_at ASC LIMIT 1000`,
        [access.workspace_id,fromValue]
      );
      const result=rows.map(row=>{
        const video=row.joined_video_id?compact
          ?{id:row.joined_video_id,file_name:row.video_file_name||"Vídeo"}
          :{
            id:row.joined_video_id,file_name:row.video_file_name||"Vídeo",
            caption:row.instagram_calendar_caption??row.instagram_scale_caption??row.video_caption??"",
            storage_path:row.video_storage_path||"",storage_provider:row.video_storage_provider||"supabase",
            thumbnail_storage_path:row.video_thumbnail_storage_path||"",size_bytes:Number(row.video_size_bytes||0),
            mime_type:row.video_mime_type||"video/mp4",platform:row.video_platform||row.platform||"instagram",
            duration_seconds:row.video_duration_seconds,cover_offset_ms:row.video_cover_offset_ms,
            cover_strategy:row.video_cover_strategy
          }:null;
        const out={
          id:row.id,created_at:row.created_at,video_id:row.video_id,scheduled_at:row.scheduled_at,
          status:row.status,smart_mode:row.smart_mode,smart_strategy:row.smart_strategy,
          smart_strategy_locked:!!row.smart_strategy_locked,platform:row.platform,
          platform_account_id:row.platform_account_id,published_at:row.published_at,
          videos:video
        };
        if(!compact){
          out.trial_video_id=row.trial_video_id;out.attempt_count=row.attempt_count;
          out.last_error=row.last_error;out.instagram_media_id=row.instagram_media_id;
          out.instagram_calendar_caption=row.instagram_calendar_caption;
          out.instagram_scale_caption=row.instagram_scale_caption;
          out.pretrial=null;out.calendar_metrics=null;
        }
        return out;
      });
      return send(res,200,result);
    }
    if(resource==="production"){
      const [jobs,integrations,workers]=await Promise.all([
        queryRows(sql,
          "SELECT id::text,storage_provider,original_file_name,original_mime_type,original_size_bytes,frame_file_name,frame_mime_type,frame_size_bytes,status,progress,runninghub_task_id,result_storage_path,result_video_id::text,credits_used,credits_before,credits_after,runninghub_cost_money,runninghub_third_party_cost_money,runninghub_runtime_seconds,attempt_count,max_attempts,started_at,completed_at,last_error,meta,created_at,updated_at FROM public.production_jobs WHERE user_id=$1::uuid AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 100",
          [access.user_id]),
        queryRows(sql,"SELECT enabled,account_label,config FROM public.integrations WHERE provider='runninghub' LIMIT 1"),
        queryRows(sql,"SELECT worker_name,last_heartbeat,last_success_at,last_error,last_jobs,updated_at FROM public.worker_runtime WHERE worker_name='production' LIMIT 1")
      ]);
      const integration=integrations[0]||{};
      const worker=workers[0]||null;
      const jobsSafe=jobs.map(job=>({...job,meta:safeMeta(job.meta||{})}));
      return send(res,200,{
        jobs:jobsSafe,imagePipelineQueue:null,
        integration:{enabled:!!integration.enabled,account_label:integration.account_label||"RunningHub",config:publicIntegrationConfig(integration.config||{})},
        worker:worker?{...worker,online:online(worker)}:null
      });
    }
    if(resource==="face-swap"||resource==="image-pipeline"){
      const [jobs,integrations,workers,faceCount,prodActive,prodWaiting]=await Promise.all([
        queryRows(sql,
          "SELECT id::text,storage_provider,original_storage_path,original_file_name,original_mime_type,original_size_bytes,frame_storage_path,frame_file_name,frame_mime_type,frame_size_bytes,status,progress,auto_send,runninghub_task_id,runninghub_frame_file,result_storage_path,result_file_name,result_mime_type,result_size_bytes,production_job_id::text,attempt_count,max_attempts,started_at,completed_at,last_error,meta,created_at,updated_at,credits_before,credits_after,credits_used,runninghub_cost_money,runninghub_third_party_cost_money,runninghub_runtime_seconds FROM public.face_swap_jobs WHERE user_id=$1::uuid AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 100",
          [access.user_id]),
        queryRows(sql,"SELECT enabled,config FROM public.integrations WHERE provider='runninghub' LIMIT 1"),
        queryRows(sql,"SELECT worker_name,last_heartbeat,last_success_at,last_error,last_jobs,updated_at FROM public.worker_runtime WHERE worker_name='production' LIMIT 1"),
        queryRows(sql,"SELECT count(*)::int AS n FROM public.face_swap_jobs WHERE user_id=$1::uuid AND status IN ('uploading','queued','running')",[access.user_id]),
        queryRows(sql,"SELECT count(*)::int AS n FROM public.production_jobs WHERE user_id=$1::uuid AND status IN ('uploading','queued','running')",[access.user_id]),
        queryRows(sql,"SELECT count(*)::int AS n FROM public.production_jobs WHERE user_id=$1::uuid AND status='waiting'",[access.user_id])
      ]);
      const linkedIds=jobs.map(job=>job.production_job_id).filter(Boolean);
      const linked=linkedIds.length?await queryRows(sql,
        "SELECT id::text,status,progress,result_video_id::text,result_storage_path,original_file_name,credits_used,runninghub_cost_money,runninghub_third_party_cost_money,runninghub_runtime_seconds,started_at,completed_at,last_error,meta,updated_at FROM public.production_jobs WHERE id=ANY($1::uuid[]) AND user_id=$2::uuid",
        [linkedIds,access.user_id]):[];
      const byId=new Map(linked.map(row=>[row.id,row]));
      const integration=integrations[0]||{},worker=workers[0]||null,raw=integration.config||{};
      return send(res,200,{
        jobs:jobs.map(job=>{
          const meta=safeMeta(job.meta||{});
          const production=job.production_job_id?byId.get(job.production_job_id)||null:null;
          return {
            ...job,meta,
            production:production?{...production,meta:safeMeta(production.meta||{})}:null,
            media:{
              original:!!job.original_storage_path,
              frame:!!job.frame_storage_path||!!meta.face_swap_result?.path,
              reuseOriginal:!!job.original_storage_path,
              reuseFrame:!!job.frame_storage_path||!!meta.face_swap_result?.path
            }
          };
        }),
        runninghub:{concurrency:Math.max(1,Math.min(10,Number(raw.concurrency||1))),face_swap_active:Number(faceCount[0]?.n||0),production_active:Number(prodActive[0]?.n||0),total_active:Number(faceCount[0]?.n||0)+Number(prodActive[0]?.n||0),production_waiting:Number(prodWaiting[0]?.n||0)},
        workflow:{
          enabled:integration.enabled!==false&&raw.faceSwapEnabled!==false,
          configured:!!(raw.apiKeyConfigured!==false&&raw.apiKeyCipher&&raw.apiKeyIv&&raw.faceSwapWorkflowId&&raw.faceSwapReferenceNodeId),
          workflow_id:String(raw.faceSwapWorkflowId||""),
          character_node_id:String(raw.faceSwapCharacterNodeId||"23"),
          reference_node_id:String(raw.faceSwapReferenceNodeId||"17"),
          output_node_id:String(raw.faceSwapOutputNodeId||"240"),
          fixed_character:true,character:null,character_presets:{}
        },
        worker:worker?{...worker,online:online(worker)}:null
      });
    }
    if(resource==="automation"){
      const compact=url.searchParams.get("compact")==="1";
      const [workers,recommendations,settings,validation,jobs]=await Promise.all([
        queryRows(sql,"SELECT worker_name,last_heartbeat,last_success_at,last_error,last_jobs,updated_at FROM public.worker_runtime ORDER BY worker_name"),
        queryRows(sql,"SELECT weekday,rank,recommended_time,score,confidence,sample_count,recommendation_type,updated_at FROM public.smart_recommendations ORDER BY weekday,rank"),
        queryRows(sql,"SELECT key,value FROM public.app_settings WHERE key=ANY($1::text[])",[["automation","smart_scheduler","min_gap_minutes","posts_per_day","timezone","schedule_distribution"]]),
        queryRows(sql,"SELECT id::text,weekday,rank,state,champion_time,champion_score,champion_confidence,champion_sample_count,candidate_time,candidate_score,candidate_confidence,candidate_sample_count,validation_streak,challenger_streak,challenger_fail_streak,decline_streak,rollback_time,rollback_score,validated_at,revalidate_started_at,last_decision_at,last_evidence_at,updated_at FROM public.smart_time_validation ORDER BY weekday,rank"),
        compact?Promise.resolve([]):queryRows(sql,"SELECT id::text,job_type,platform,status,run_at,attempts,max_attempts,last_error,payload,schedule_id::text FROM public.job_queue WHERE status=ANY($1::text[]) ORDER BY run_at LIMIT 50",[["pending","running","failed"]])
      ]);
      const settingsMap=Object.fromEntries(settings.map(row=>[row.key,row.value]));
      return send(res,200,{
        workers:workers.map(w=>({...w,online:online(w)})),
        recommendations,settings:settingsMap,validations:validation,jobs
      });
    }
    return send(res,404,{ok:false,error:"neon_read_resource_not_supported",resource});
  }catch(error){
    console.error("neon-read",resource,String(error?.message||error).slice(0,240));
    return send(res,503,{ok:false,error:"neon_read_unavailable",resource});
  }
}


async function neonWrite(req,res,config){
  const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
  const proof=await verifyAuthSession(config,token);
  if(proof.status!==200)return send(res,proof.status,{ok:false,error:proof.error});
  if(proof.access.role!=="admin")return send(res,403,{ok:false,error:"forbidden"});
  if(!sameAppOrigin(req))return send(res,403,{ok:false,error:"forbidden_origin"});
  if(!["PATCH","DELETE"].includes(req.method))return send(res,405,{ok:false,error:"method_not_allowed"});
  let body={};try{body=jsonBody(req)}catch{return send(res,413,{ok:false,error:"invalid_request"});}
  const id=String(body.id||"");
  if(!/^[0-9a-f-]{36}$/i.test(id))return send(res,400,{ok:false,error:"invalid_schedule_id"});
  try{
    const sql=neonClient();
    if(req.method==="DELETE"){
      const rows=await queryRows(sql,"UPDATE public.schedules s SET status='cancelled',updated_at=now() FROM public.platform_accounts a WHERE s.id=$1::uuid AND s.platform_account_id=a.id AND a.workspace_id=$2::uuid AND s.status<>'cancelled' RETURNING s.id::text,s.status",[id,proof.access.workspace_id]);
      if(!rows.length)return send(res,404,{ok:false,error:"schedule_not_found"});
      return send(res,200,{ok:true,schedule:rows[0]});
    }
    const sets=[],values=[id,proof.access.workspace_id];
    const add=(column,value,cast="")=>{values.push(value);sets.push(column+"=$"+values.length+cast)};
    if(Object.prototype.hasOwnProperty.call(body,"scheduled_at")){const date=new Date(body.scheduled_at);if(!Number.isFinite(date.getTime()))return send(res,400,{ok:false,error:"invalid_scheduled_at"});add("scheduled_at",date.toISOString(),"::timestamptz");}
    if(Object.prototype.hasOwnProperty.call(body,"status")){const value=String(body.status||"");if(!["scheduled","queued","processing","published","failed","cancelled"].includes(value))return send(res,400,{ok:false,error:"invalid_schedule_status"});add("status",value);}
    if(Object.prototype.hasOwnProperty.call(body,"smart_mode")){const value=String(body.smart_mode||"");if(!["manual","auto","bulk_1m"].includes(value))return send(res,400,{ok:false,error:"invalid_smart_mode"});add("smart_mode",value);}
    if(Object.prototype.hasOwnProperty.call(body,"smart_strategy")){const value=String(body.smart_strategy||"");if(!["manual","tested","test","strong","stable"].includes(value))return send(res,400,{ok:false,error:"invalid_smart_strategy"});add("smart_strategy",value);}
    if(Object.prototype.hasOwnProperty.call(body,"smart_strategy_locked")){if(typeof body.smart_strategy_locked!=="boolean")return send(res,400,{ok:false,error:"invalid_smart_strategy_locked"});add("smart_strategy_locked",body.smart_strategy_locked,"::boolean");}
    for(const field of ["instagram_calendar_caption","instagram_scale_caption"]){if(Object.prototype.hasOwnProperty.call(body,field)){if(body[field]!==null&&typeof body[field]!=="string")return send(res,400,{ok:false,error:"invalid_caption"});if(typeof body[field]==="string"&&body[field].length>2200)return send(res,400,{ok:false,error:"caption_too_long"});add(field,body[field]);}}
    if(!sets.length)return send(res,400,{ok:false,error:"no_supported_schedule_fields"});
    sets.push("updated_at=now()");
    const rows=await queryRows(sql,"UPDATE public.schedules s SET "+sets.join(", ")+" FROM public.platform_accounts a WHERE s.id=$1::uuid AND s.platform_account_id=a.id AND a.workspace_id=$2::uuid RETURNING s.id::text,s.scheduled_at,s.status,s.smart_mode,s.smart_strategy,s.smart_strategy_locked,s.platform_account_id::text,s.instagram_calendar_caption,s.instagram_scale_caption,s.updated_at",values);
    if(!rows.length)return send(res,404,{ok:false,error:"schedule_not_found"});
    return send(res,200,{ok:true,schedule:rows[0]});
  }catch(error){console.error("neon-write-schedule",String(error?.message||error).slice(0,220));return send(res,503,{ok:false,error:"neon_write_unavailable"});}
}


async function neonPipelineWrite(req,res,config){
  const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
  const proof=await verifyAuthSession(config,token);
  if(proof.status!==200)return send(res,proof.status,{ok:false,error:proof.error});
  if(proof.access.role!=="admin"||proof.access.user_id!==OWNER_ID)return send(res,403,{ok:false,error:"forbidden"});
  if(!sameAppOrigin(req))return send(res,403,{ok:false,error:"forbidden_origin"});
  if(!["POST","PATCH","DELETE"].includes(req.method))return send(res,405,{ok:false,error:"method_not_allowed"});
  let body={};try{body=jsonBody(req)}catch{return send(res,413,{ok:false,error:"invalid_request"});}
  const url=new URL(req.url||"/","https://cloudent.invalid");
  const action=String(url.searchParams.get("pipeline_action")||"");
  const id=String(body.id||"");
  if(!/^[0-9a-f-]{36}$/i.test(id))return send(res,400,{ok:false,error:"invalid_job_id"});
  let operation="";
  let resultRows=[];
  let sql;
  try{sql=neonClient()}catch{return send(res,503,{ok:false,error:"neon_database_unavailable"});}
  if(action==="image-pipeline-priority"&&req.method==="PATCH"){
    if(typeof body.prioritized!=="boolean")return send(res,400,{ok:false,error:"invalid_priority"});
    operation=body.prioritized?"prioritize":"unprioritize";
  }else if(action==="image-pipeline-job"&&req.method==="DELETE"){
    operation="delete";
    const owned=await queryRows(sql,"SELECT meta FROM public.face_swap_jobs WHERE id=$1::uuid AND user_id=$2::uuid AND hidden_at IS NULL LIMIT 1",[id,proof.access.user_id]);
    if(!owned.length)return send(res,404,{ok:false,error:"Vídeo não encontrado."});
    if(owned[0]?.meta?.video_workflow?.key!=="genjutsu")return send(res,501,{ok:false,error:"A exclusão desta etapa do Face Swap ainda não foi migrada para o Neon."});
  }else if(action==="production-schedule"&&req.method==="POST"){
    const accountId=String(body.platform_account_id||"");
    const scheduledAt=String(body.scheduled_at||"");
    const allowedAccounts=new Set(["c5f2fdd6-00e8-4ca7-adb8-281aa922ad0a","baab42af-479d-4501-88d6-598be5c4e768"]);
    if(!allowedAccounts.has(accountId))return send(res,400,{ok:false,error:"Conta Instagram não permitida para esta migração."});
    if(!Number.isFinite(Date.parse(scheduledAt)))return send(res,400,{ok:false,error:"Horário inválido."});
    const owned=await queryRows(sql,"SELECT meta FROM public.production_jobs WHERE id=$1::uuid AND user_id=$2::uuid AND hidden_at IS NULL LIMIT 1",[id,proof.access.user_id]);
    if(!owned.length)return send(res,404,{ok:false,error:"Vídeo não encontrado."});
    if(owned[0]?.meta?.workflow_key!=="genjutsu"||String(owned[0]?.meta?.workflow_id||"")!=="2124648844280733698")
      return send(res,501,{ok:false,error:"A agenda dos outros fluxos ainda não foi migrada para o Neon."});
    resultRows=await queryRows(sql,
      "SELECT public.schedule_genjutsu_result($1::uuid,$2::uuid,$3::uuid,$4::timestamptz,$5::text) AS result",
      [id,proof.access.user_id,accountId,scheduledAt,String(body.caption||"").slice(0,2200)]
    );
    let result=resultRows[0]?.result||{ok:false,status:404,error:"Vídeo não encontrado."};
    if(typeof result==="string"){try{result=JSON.parse(result)}catch{result={ok:false,status:503,error:"invalid_pipeline_response"}}}
    const status=Number(result.status||0);
    return send(res,result.ok===true?200:(status>=400&&status<=599?status:409),result);
  }else{
    return send(res,404,{ok:false,error:"neon_pipeline_operation_not_supported"});
  }
  try{
    const rows=await queryRows(sql,
      "SELECT public.genjutsu_queue_action($1::uuid,$2::uuid,$3::text) AS result",
      [id,proof.access.user_id,operation]
    );
    let result=rows[0]?.result||{ok:false,status:404,error:"Vídeo não encontrado."};
    if(typeof result==="string"){try{result=JSON.parse(result)}catch{result={ok:false,status:503,error:"invalid_pipeline_response"}}}
    const status=Number(result.status||0);
    return send(res,result.ok===true?200:(status>=400&&status<=599?status:409),result);
  }catch(error){
    console.error("neon-pipeline-write",String(error?.message||error).slice(0,220));
    return send(res,503,{ok:false,error:"neon_pipeline_write_unavailable"});
  }
}


const KEY_VAULT_PROVIDERS={
  runninghub:["apiKey"],
  instagram_meta:["pageAccessToken"],
  backblaze:["accountId","accessKeyId","secretAccessKey","bucket","endpoint"],
  gemini:["apiKey"],
  x:["clientId","clientSecret"],
  instagram_session:["sessionId"],
  buffer:["apiKey"]
};
function keyVaultSecret(){
  const raw=String(process.env.CF_INTEGRATION_VAULT_KEY||"").trim();
  if(!/^[a-f0-9]{64}$/i.test(raw))throw new Error("integration_vault_key_missing");
  return Buffer.from(raw,"hex");
}
function keyVaultAad(provider,slot,field){
  return Buffer.from("cloudentflow:key-vault:v1:"+provider+":"+slot+":"+field,"utf8");
}
function encryptVaultField(provider,slot,field,value){
  const iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",keyVaultSecret(),iv);
  cipher.setAAD(keyVaultAad(provider,slot,field));
  const ciphertext=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);
  return {algorithm:"A256GCM",iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),ciphertext:ciphertext.toString("base64")};
}
function decryptVaultField(provider,slot,field,record){
  if(record?.algorithm!=="A256GCM")throw new Error("vault_cipher_format_invalid");
  const decipher=createDecipheriv("aes-256-gcm",keyVaultSecret(),Buffer.from(record.iv,"base64"));
  decipher.setAAD(keyVaultAad(provider,slot,field));
  decipher.setAuthTag(Buffer.from(record.tag,"base64"));
  return Buffer.concat([decipher.update(Buffer.from(record.ciphertext,"base64")),decipher.final()]).toString("utf8");
}
function vaultRecordKey(provider,slot){return "cloudent_key_vault:"+provider+":"+slot;}
function vaultPublicState(rows){
  const state={};
  for(const provider of Object.keys(KEY_VAULT_PROVIDERS)){
    state[provider]={primary:{configured:false,fields:[],updated_at:null},reserve:{configured:false,fields:[],updated_at:null}};
  }
  for(const row of rows){
    const parts=String(row.key||"").split(":");
    const provider=parts[1],slot=parts[2];
    if(!state[provider]||!["primary","reserve"].includes(slot))continue;
    const fields=row.value?.fields&&typeof row.value.fields==="object"?row.value.fields:{};
    state[provider][slot]={
      configured:Object.keys(fields).length>0,
      fields:Object.keys(fields).filter(x=>KEY_VAULT_PROVIDERS[provider].includes(x)),
      updated_at:row.updated_at||row.value?.updated_at||null
    };
  }
  return state;
}
async function testVaultCredential(provider,values,slot=null){
  const timeout=ms=>AbortSignal.timeout(ms);
  if(provider==="runninghub"){
    const key=String(values.apiKey||"");
    if(key.length<8)throw new Error("runninghub_api_key_missing");
    const response=await fetch("https://www.runninghub.ai/uc/openapi/accountStatus",{
      method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},
      body:JSON.stringify({apikey:key}),signal:timeout(12000),redirect:"error"
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok||Number(data?.code)!==0)throw new Error("runninghub_credential_rejected");
    return {ok:true,message:"API Key RunningHub validada. Nenhum workflow foi executado."};
  }
  if(provider==="instagram_meta"){
    const token=String(values.pageAccessToken||"");
    if(token.length<20)throw new Error("instagram_meta_token_missing");
    const expectedInstagramBySlot={
      primary:"17841447116455294",
      reserve:"17841455919963997"
    };
    const expectedInstagramId=expectedInstagramBySlot[slot]||null;
    const fields=expectedInstagramId?"id,name,instagram_business_account{id,username}":"id";
    const response=await fetch("https://graph.facebook.com/v24.0/me?fields="+encodeURIComponent(fields),{
      method:"GET",headers:{Authorization:"Bearer "+token},
      signal:timeout(12000),redirect:"error"
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data?.id)throw new Error("instagram_meta_credential_rejected");
    if(expectedInstagramId&&!data?.instagram_business_account?.id)throw new Error("instagram_meta_professional_account_missing");
    if(expectedInstagramId&&String(data.instagram_business_account.id)!==expectedInstagramId)throw new Error("instagram_meta_account_mismatch");
    const username=data?.instagram_business_account?.username;
    return {ok:true,message:"Token Meta validado para "+(username?"@"+username:"a conta Instagram esperada")+". Nenhuma publicação foi iniciada."};
  }
  if(provider==="backblaze"){
    const id=String(values.accessKeyId||""),secret=String(values.secretAccessKey||"");
    if(id.length<8||secret.length<16)throw new Error("backblaze_credentials_incomplete");
    const response=await fetch("https://api.backblazeb2.com/b2api/v3/b2_authorize_account",{
      method:"GET",headers:{Authorization:"Basic "+Buffer.from(id+":"+secret).toString("base64")},
      signal:timeout(12000),redirect:"error"
    });
    if(!response.ok)throw new Error("backblaze_credential_rejected");
    const data=await response.json().catch(()=>({}));
    return {ok:true,message:"Credenciais B2 aceitas. O acesso ao bucket e o endpoint ainda precisam ser testados no fluxo de upload."};
  }
  if(provider==="gemini"){
    const key=String(values.apiKey||"");
    if(key.length<12)throw new Error("gemini_api_key_missing");
    const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",{
      method:"GET",headers:{"x-goog-api-key":key},signal:timeout(12000),redirect:"error"
    });
    if(!response.ok)throw new Error("gemini_credential_rejected");
    return {ok:true,message:"Chave Gemini aceita. Nenhuma geração foi iniciada."};
  }
  if(provider==="x")return {ok:true,tested:false,message:"App X salvo. A validação ocorre ao iniciar o fluxo OAuth oficial; não foi disparada autorização."};
  if(provider==="instagram_session")return {ok:true,tested:false,message:"Session ID salvo. A validação de sessão é feita no Extrator e depende da resposta do Instagram."};
  if(provider==="buffer")return {ok:true,tested:false,message:"Token Buffer salvo. A validação é feita ao carregar os canais no X Studio."};
  throw new Error("vault_provider_not_supported");
}
async function neonCredentialImport(req,res,config){
  if(req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});
  const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
  const proof=await verifyAuthSession(config,token);
  if(proof.status!==200)return send(res,proof.status,{ok:false,error:proof.error});
  if(proof.access.role!=="admin"||proof.access.user_id!==OWNER_ID)return send(res,403,{ok:false,error:"forbidden"});
  let body={};try{body=jsonBody(req)}catch{return send(res,413,{ok:false,error:"invalid_request"});}
  const runninghubKey=String(body.runninghub?.apiKey||"").trim();
  const accounts=Array.isArray(body.instagram)?body.instagram:[];
  const expected=[
    {id:"c5f2fdd6-00e8-4ca7-adb8-281aa922ad0a",external:"17841447116455294",slot:"primary"},
    {id:"baab42af-479d-4501-88d6-598be5c4e768",external:"17841455919963997",slot:"reserve"}
  ];
  if(!runninghubKey||accounts.length!==2)return send(res,400,{ok:false,error:"credential_payload_incomplete"});
  const normalized=expected.map(item=>{
    const supplied=accounts.find(x=>String(x.account_id||"")===item.id);
    return {...item,token:String(supplied?.page_access_token||"").trim()};
  });
  if(normalized.some(x=>x.token.length<20))return send(res,400,{ok:false,error:"instagram_credentials_incomplete"});
  let sql;
  try{sql=neonClient();keyVaultSecret()}catch{return send(res,503,{ok:false,error:"integration_vault_not_configured"});}
  try{
    await testVaultCredential("runninghub",{apiKey:runninghubKey});
    for(const account of normalized)await testVaultCredential("instagram_meta",{pageAccessToken:account.token});
    const save=async(provider,slot,values)=>{
      const recordKey=vaultRecordKey(provider,slot);
      const rows=await queryRows(sql,"SELECT value FROM public.app_settings WHERE key=$1 LIMIT 1",[recordKey]);
      const stored=rows[0]?.value&&typeof rows[0].value==="object"?rows[0].value:{};
      const fields=stored.fields&&typeof stored.fields==="object"?{...stored.fields}:{};
      for(const [field,value] of Object.entries(values))fields[field]=encryptVaultField(provider,slot,field,value);
      const now=new Date().toISOString();
      const value={version:1,provider,slot,fields,updated_at:now,updated_by:OWNER_ID};
      await sql.query("INSERT INTO public.app_settings(id,key,value,updated_at) VALUES(gen_random_uuid(),$1,$2::jsonb,$3::timestamptz) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at",[recordKey,JSON.stringify(value),now]);
    };
    await save("runninghub","reserve",{apiKey:runninghubKey});
    for(const account of normalized)await save("instagram_meta",account.slot,{pageAccessToken:account.token});
    await sql.query(
      "UPDATE public.integrations SET enabled=true,config=jsonb_set(jsonb_set(COALESCE(config,'{}'::jsonb),'{apiKeyConfigured}','true'::jsonb),'{vaultApiKeyConfigured}','true'::jsonb),last_verified_at=now(),updated_at=now() WHERE provider='runninghub'"
    );
    for(const account of normalized){
      await sql.query(
        "UPDATE public.platform_accounts SET enabled=true,config=jsonb_set(COALESCE(config,'{}'::jsonb),'{status}','\"connected\"'::jsonb),updated_at=now() WHERE id=$1::uuid AND external_account_id=$2",
        [account.id,account.external]
      );
    }
    return send(res,200,{ok:true,backend:"neon",runninghub:{validated:true},instagram:normalized.map(x=>({account_id:x.id,slot:x.slot,validated:true})),workflows:{production:"2100995504908824578",face_swap:"2098806180381810689"}});
  }catch(error){
    const message=String(error?.message||error);
    const safe=/runninghub_credential_rejected|instagram_meta_credential_rejected|_missing|incomplete|invalid/.test(message)?message:"credential_import_failed";
    console.error("neon-credential-import",safe);
    return send(res,422,{ok:false,error:safe});
  }
}

async function integrationKeyVault(req,res,config){
  const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
  const proof=await verifyAuthSession(config,token);
  if(proof.status!==200)return send(res,proof.status,{ok:false,error:proof.error});
  if(proof.access.role!=="admin"||proof.access.user_id!==OWNER_ID)return send(res,403,{ok:false,error:"forbidden"});
  let body={};
  if(req.method==="POST"){
    if(!sameAppOrigin(req))return send(res,403,{ok:false,error:"forbidden_origin"});
    try{body=jsonBody(req)}catch{return send(res,413,{ok:false,error:"invalid_request"});}
  }
  if(!["GET","POST"].includes(req.method))return send(res,405,{ok:false,error:"method_not_allowed"});
  let sql;
  try{sql=neonClient();keyVaultSecret();}
  catch{return send(res,503,{ok:false,error:"integration_vault_not_configured"});}
  try{
    if(req.method==="GET"){
      const rows=await queryRows(sql,
        "SELECT key,value,updated_at FROM public.app_settings WHERE key LIKE 'cloudent_key_vault:%'",
        []);
      return send(res,200,{ok:true,providers:vaultPublicState(rows)});
    }
    const provider=String(body.provider||"");
    const slot=String(body.slot||"reserve");
    const operation=String(body.operation||"save");
    if(!Object.prototype.hasOwnProperty.call(KEY_VAULT_PROVIDERS,provider)||!["primary","reserve"].includes(slot)){
      return send(res,400,{ok:false,error:"invalid_vault_scope"});
    }
    const recordKey=vaultRecordKey(provider,slot);
    if(operation==="clear"){
      await sql.query("DELETE FROM public.app_settings WHERE key=$1",[recordKey]);
      return send(res,200,{ok:true,cleared:true});
    }
    const rows=await queryRows(sql,"SELECT value FROM public.app_settings WHERE key=$1 LIMIT 1",[recordKey]);
    const stored=rows[0]?.value&&typeof rows[0].value==="object"?rows[0].value:{};
    const encryptedFields=stored.fields&&typeof stored.fields==="object"?{...stored.fields}:{};
    if(operation==="save"){
      const incoming=body.values&&typeof body.values==="object"?body.values:{};
      let changed=0;
      for(const field of KEY_VAULT_PROVIDERS[provider]){
        if(typeof incoming[field]!=="string"||!incoming[field].trim())continue;
        const value=incoming[field].trim();
        if(value.length>8192||/[\u0000\r\n]/.test(value))return send(res,400,{ok:false,error:"invalid_secret_value",field});
        encryptedFields[field]=encryptVaultField(provider,slot,field,value);
        changed++;
      }
      if(!changed)return send(res,400,{ok:false,error:"no_secret_values_provided"});
      const now=new Date().toISOString();
      const value={version:1,provider,slot,fields:encryptedFields,updated_at:now,updated_by:OWNER_ID};
      await sql.query(
        "INSERT INTO public.app_settings(id,key,value,updated_at) VALUES(gen_random_uuid(),$1,$2::jsonb,$3::timestamptz) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at",
        [recordKey,JSON.stringify(value),now]
      );
      return send(res,200,{ok:true,saved:true,provider,slot,configured_fields:Object.keys(encryptedFields)});
    }
    if(operation==="test"){
      if(!Object.keys(encryptedFields).length)return send(res,404,{ok:false,error:"vault_slot_empty"});
      const decrypted={};
      for(const field of KEY_VAULT_PROVIDERS[provider]){
        if(encryptedFields[field])decrypted[field]=decryptVaultField(provider,slot,field,encryptedFields[field]);
      }
      const result=await testVaultCredential(provider,decrypted,slot);
      return send(res,200,{ok:true,provider,slot,...result});
    }
    return send(res,400,{ok:false,error:"invalid_vault_operation"});
  }catch(error){
    const message=String(error?.message||error);
    const safe=/runninghub_credential_rejected|instagram_meta_credential_rejected|instagram_meta_account_mismatch|instagram_meta_professional_account_missing|backblaze_credential_rejected|gemini_credential_rejected|_missing|incomplete|invalid/.test(message)
      ?message:"integration_vault_operation_failed";
    console.error("integration-key-vault",safe);
    return send(res,503,{ok:false,error:safe});
  }
}

export default async function handler(req,res){
  const requestUrl=new URL(req.url||"/","https://cloudent.invalid");
  const requestedAction=String(requestUrl.searchParams.get("action")||"").trim();
  // Temporary, read-only diagnostics for the isolated Neon migration Preview.
  // Never expose environment values, credentials, user IDs or workspace data.
  if(requestedAction==="diagnostic"){
    if(req.method!=="GET"||process.env.VERCEL_ENV!=="preview"||process.env.VERCEL_GIT_COMMIT_REF!=="migration/neon-staging-20261211"){
      return send(res,404,{ok:false,error:"not_found"});
    }
    const report={
      preview:true,
      supabaseConfig:false,
      supabaseAuth:{reachable:false,status:null},
      neon:{configured:!!String(process.env.NEON_DATABASE_URL||"").trim(),reachable:false,ownerMembership:false}
    };
    try{
      const config=supabaseConfig();
      report.supabaseConfig=true;
      try{
        const response=await fetch(config.url+"/auth/v1/settings",{
          method:"GET",headers:{apikey:config.key,"Content-Type":"application/json"},
          cache:"no-store",signal:AbortSignal.timeout(10000),redirect:"error"
        });
        report.supabaseAuth={reachable:response.ok,status:response.status};
      }catch{}
    }catch{}
    try{
      const sql=neonClient();
      const rows=await queryRows(sql,
        "SELECT EXISTS(SELECT 1 FROM public.app_members WHERE user_id=$1::uuid AND role='admin' AND enabled IS TRUE) AS owner_membership",
        [OWNER_ID]
      );
      report.neon.reachable=true;
      report.neon.ownerMembership=rows[0]?.owner_membership===true;
    }catch{}
    return send(res,200,{ok:true,...report});
  }

  if(req.method==="OPTIONS"){
    res.statusCode=204;
    res.setHeader("Cache-Control","no-store");
    return res.end();
  }
  const url=new URL(req.url||"/","https://cloudent.invalid");
  const action=String(url.searchParams.get("action")||"").trim();
  if(action==="app"){
    if(req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
    try{
      const shell=await fetch(appOrigin(req)+"/index.html",{cache:"no-store",signal:AbortSignal.timeout(10000)});
      if(!shell.ok)throw new Error("shell_unavailable");
      const html=(await shell.text()).replace("<head>",'<head><script>history.replaceState(null,"","/");</script>');
      res.statusCode=200;res.setHeader("Content-Type","text/html; charset=utf-8");res.setHeader("Cache-Control","no-store, max-age=0");return res.end(html);
    }catch{return send(res,503,{ok:false,error:"shell_unavailable"});}
  }
  if(["form","form-login","owner-link","owner-device"].includes(action))return nativeLogin(req,res,handler);
  if(action==="neon-session-verify"){
    if(req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
    let config;try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
    const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
    const proof=await verifyAuthSession(config,token);
    if(proof.status!==200)return send(res,proof.status,{ok:false,error:proof.error});
    if(proof.access.role!=="admin"||proof.access.user_id!==OWNER_ID)return send(res,403,{ok:false,error:"forbidden"});
    return send(res,200,{ok:true,owner:true});
  }
  if(action==="neon-credential-import"){
    let config;try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
    return neonCredentialImport(req,res,config);
  }
  if(action==="key-vault"){
    let config;
    try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
    return integrationKeyVault(req,res,config);
  }
  if(action==="neon-read"){
    if(req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
    let config;
    try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
    return neonRead(req,res,config);
  }
  if(action==="neon-pipeline-write"){
    let config;
    try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
    return neonPipelineWrite(req,res,config);
  }
  if(action==="neon-write"){
    let config;
    try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
    return neonWrite(req,res,config);
  }
  if(!["health","login","logout","session","recover","password"].includes(action))return send(res,404,{ok:false,error:"not_found"});
  if(action==="health"&&req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
  if(action!=="health"&&req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});
  if(req.method==="POST"&&req.headers.origin&&!sameAppOrigin(req))return send(res,403,{ok:false,error:"forbidden_origin"});
  let config;
  try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
  let body;
  try{body=jsonBody(req)}catch{return send(res,413,{ok:false,error:"invalid_request"});}
  if(action==="health"){
    const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
    const proof=await verifyAuthSession(config,token);
    if(proof.status!==200)return send(res,proof.status,{ok:false,error:proof.error});
    try{
      const sql=neonClient();
      const rows=await queryRows(sql,
        "SELECT count(*)::int AS schedules FROM public.schedules s JOIN public.platform_accounts a ON a.id=s.platform_account_id WHERE a.workspace_id=$1::uuid AND s.status<>'cancelled'",
        [proof.access.workspace_id]
      );
      return send(res,200,{ok:true,service:"CloudentFlow Backend",stage:5,schedules:Number(rows[0]?.schedules||0),user:proof.access.user_id,backend:"neon"});
    }catch{return send(res,503,{ok:false,error:"neon_database_unavailable"});}
  }
  if(action==="login"){
    const result=await login(config,body);
    if(result.status===200&&result.payload?.session?.access_token){
      res.setHeader("Set-Cookie","cf_access="+encodeURIComponent(result.payload.session.access_token)+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600");
    }
    return send(res,result.status,result.payload);
  }
  if(action==="session"){
    const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
    const proof=await verifyAuthSession(config,token);
    return send(res,proof.status,proof.status===200?proof.access:{ok:false,error:proof.error});
  }
  if(action==="logout"){
    const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
    if(token){
      try{await authFetch(config,"/logout",{method:"POST",token})}catch{}
    }
    res.setHeader("Set-Cookie",["cf_access=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0","cf_owner_refresh=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",clearOwnerDeviceCookie]);
    return send(res,200,{ok:true});
  }
  if(action==="recover"){
    const email=typeof body.email==="string"?body.email.trim():"";
    if(!email||email.length>320)return send(res,400,{ok:false,error:"invalid_email"});
    try{
      const redirectTo=appOrigin(req)+"/recuperar-acesso.html";
      const upstream=await authFetch(config,"/recover?redirect_to="+encodeURIComponent(redirectTo),{method:"POST",body:{email}});
      if(upstream.response.status===429)return send(res,429,{ok:false,error:"rate_limited"});
      if(!upstream.response.ok)return send(res,503,{ok:false,error:"recovery_unavailable"});
      return send(res,200,{ok:true});
    }catch{return send(res,503,{ok:false,error:"recovery_unavailable"});}
  }
  if(action==="password"){
    const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"").trim();
    const password=typeof body.password==="string"?body.password:"";
    if(!token||password.length<8||password.length>4096)return send(res,400,{ok:false,error:"invalid_password"});
    try{
      const upstream=await authFetch(config,"/user",{method:"PUT",token,body:{password}});
      if(!upstream.response.ok)return send(res,upstream.response.status===401?401:503,{ok:false,error:"password_update_failed"});
      return send(res,200,{ok:true});
    }catch{return send(res,503,{ok:false,error:"password_update_failed"});}
  }
  return send(res,404,{ok:false,error:"not_found"});
}
