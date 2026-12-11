import { neon } from "@neondatabase/serverless";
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
    apiKeyConfigured:!!raw.apiKeyCipher&&raw.apiKeyConfigured!==false,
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
    if(resource==="platform-accounts"){
      const [accounts,links,settings]=await Promise.all([
        queryRows(sql,
          "SELECT id::text,platform,external_account_id,account_label,enabled,config,created_at,updated_at FROM public.platform_accounts WHERE workspace_id=$1::uuid ORDER BY created_at ASC",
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
    if(resource==="face-swap"){
      const [jobs,integrations,workers,faceCount,prodActive,prodWaiting]=await Promise.all([
        queryRows(sql,
          "SELECT id::text,storage_provider,original_file_name,original_mime_type,original_size_bytes,frame_storage_path,frame_file_name,frame_mime_type,frame_size_bytes,status,progress,auto_send,runninghub_task_id,runninghub_frame_file,result_storage_path,result_file_name,result_mime_type,result_size_bytes,production_job_id::text,attempt_count,max_attempts,started_at,completed_at,last_error,meta,created_at,updated_at,credits_before,credits_after,credits_used,runninghub_cost_money,runninghub_third_party_cost_money,runninghub_runtime_seconds FROM public.face_swap_jobs WHERE user_id=$1::uuid AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 100",
          [access.user_id]),
        queryRows(sql,"SELECT enabled,config FROM public.integrations WHERE provider='runninghub' LIMIT 1"),
        queryRows(sql,"SELECT worker_name,last_heartbeat,last_success_at,last_error,last_jobs,updated_at FROM public.worker_runtime WHERE worker_name='production' LIMIT 1"),
        queryRows(sql,"SELECT count(*)::int AS n FROM public.face_swap_jobs WHERE user_id=$1::uuid AND status IN ('uploading','queued','running')",[access.user_id]),
        queryRows(sql,"SELECT count(*)::int AS n FROM public.production_jobs WHERE user_id=$1::uuid AND status IN ('uploading','queued','running')",[access.user_id]),
        queryRows(sql,"SELECT count(*)::int AS n FROM public.production_jobs WHERE user_id=$1::uuid AND status='waiting'",[access.user_id])
      ]);
      const linkedIds=jobs.map(job=>job.production_job_id).filter(Boolean);
      const linked=linkedIds.length?await queryRows(sql,
        "SELECT id::text,status,progress,result_video_id::text,result_storage_path,credits_used,runninghub_cost_money,runninghub_third_party_cost_money,runninghub_runtime_seconds,started_at,completed_at,last_error,updated_at FROM public.production_jobs WHERE id=ANY($1::uuid[]) AND user_id=$2::uuid",
        [linkedIds,access.user_id]):[];
      const byId=new Map(linked.map(row=>[row.id,row]));
      const integration=integrations[0]||{},worker=workers[0]||null,raw=integration.config||{};
      return send(res,200,{
        jobs:jobs.map(job=>({...job,meta:safeMeta(job.meta||{}),production:job.production_job_id?byId.get(job.production_job_id)||null:null})),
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
export default async function handler(req,res){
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
  if(action==="neon-read"){
    if(req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
    let config;
    try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
    return neonRead(req,res,config);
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
