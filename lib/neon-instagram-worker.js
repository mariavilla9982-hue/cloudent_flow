import { isTransientNeonError, retryNeonOperation } from "./neon-db-recovery.js";
import { setTimeout as delay } from "node:timers/promises";
import { advancePhoto } from "./neon-face-swap-photo.js";
import { syncPoints } from "./neon-admin-panels.js";
import { runningHubRequest, runningHubCheck } from "./neon-runninghub-client.js";
import { genjutsuReadiness, advanceGenjutsuQueue, enrichGenjutsuFailures } from "./neon-genjutsu.js";
import { refreshInstagramAccountMetrics } from "./neon-instagram-metrics.js";
import { processNeonInstagramTrials } from "./neon-instagram-trials.js";
import { neon } from "@neondatabase/serverless";
import { loadInstagramTargets, instagramTarget } from "./neon-instagram-accounts.js";
import { createDecipheriv, createHash, createHmac, createPublicKey, randomUUID, timingSafeEqual, verify as verifySignature } from "node:crypto";

const workspaceId = () => String(process.env.CF_NEON_ADMIN_WORKSPACE_ID || "").trim();
const IG_GRAPH_VERSION = "v26.0";
const IG_WORKER_GRACE_MS = 60 * 60 * 1000;

let githubOidcJwksCache = null;
let githubOidcJwksExpiresAt = 0;

async function verifyGitHubActionsOidc(token) {
  try {
    const parts=String(token||"").split(".");
    if(parts.length!==3)return false;
    const header=JSON.parse(Buffer.from(parts[0],"base64url").toString("utf8"));
    const claims=JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"));
    if(header.alg!=="RS256"||!header.kid)return false;
    const now=Math.floor(Date.now()/1000);
    const audience=Array.isArray(claims.aud)?claims.aud:[claims.aud];
    const expectedWorkflow="mariavilla9982-hue/cloudent_flow/.github/workflows/cloudentflow-instagram-worker.yml@refs/heads/main";
    if(claims.iss!=="https://token.actions.githubusercontent.com"||
       !audience.includes("cloudentflow-instagram-worker")||
       claims.repository!=="mariavilla9982-hue/cloudent_flow"||
       claims.repository_owner!=="mariavilla9982-hue"||
       claims.ref!=="refs/heads/main"||
       claims.workflow_ref!==expectedWorkflow||
       !["schedule","workflow_dispatch"].includes(claims.event_name)||
       !Number.isFinite(Number(claims.exp))||Number(claims.exp)<=now||
       (Number.isFinite(Number(claims.nbf))&&Number(claims.nbf)>now+30)||
       claims.sub!=="repo:mariavilla9982-hue/cloudent_flow:ref:refs/heads/main")return false;
    if(!githubOidcJwksCache||Date.now()>githubOidcJwksExpiresAt) {
      const response=await fetch("https://token.actions.githubusercontent.com/.well-known/jwks",{
        cache:"no-store",signal:AbortSignal.timeout(8000)
      });
      if(!response.ok)return false;
      const body=await response.json();
      if(!Array.isArray(body.keys))return false;
      githubOidcJwksCache=body.keys;
      githubOidcJwksExpiresAt=Date.now()+5*60*1000;
    }
    const jwk=githubOidcJwksCache.find(key=>key.kid===header.kid&&key.kty==="RSA"&&key.use==="sig"&&(!key.alg||key.alg==="RS256"));
    if(!jwk)return false;
    const publicKey=createPublicKey({key:jwk,format:"jwk"});
    return verifySignature("RSA-SHA256",Buffer.from(parts[0]+"."+parts[1]),publicKey,Buffer.from(parts[2],"base64url"));
  } catch { return false; }
}

function igWorkerEqual(a,b) {
  const x=Buffer.from(String(a||"")), y=Buffer.from(String(b||""));
  return x.length>0 && x.length===y.length && timingSafeEqual(x,y);
}
function igWorkerRespond(res,status,body) {
  res.statusCode=status;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("Cache-Control","no-store");
  res.end(JSON.stringify(body));
}
function igWorkerDatabases() {
  const appUrl=String(process.env.CF_NEON_APP_DATABASE_URL||"").trim();
  const credentialUrl=String(process.env.NEON_DATABASE_URL||"").trim();
  const hex=String(process.env.CF_CREDENTIALS_ENCRYPTION_KEY||"").trim();
  if(!appUrl||!credentialUrl||!/^[a-f0-9]{64}$/i.test(hex)) throw new Error("worker_database_config_missing");
  return { app:neon(appUrl), credentials:neon(credentialUrl), key:Buffer.from(hex,"hex") };
}
async function igWorkerCredential(sql,key,name) {
  const rows=await sql.query("select ciphertext,nonce,auth_tag from cloudent_private.api_credentials where credential_key=$1 and account_label<>'needs_update' limit 1",[name]);
  if(!rows[0]) throw new Error("credential_missing:"+name);
  try {
    const decipher=createDecipheriv("aes-256-gcm",key,Buffer.from(rows[0].nonce,"base64"));
    decipher.setAuthTag(Buffer.from(rows[0].auth_tag,"base64"));
    return Buffer.concat([decipher.update(Buffer.from(rows[0].ciphertext,"base64")),decipher.final()]).toString("utf8");
  } catch { throw new Error("credential_decryption_failed:"+name); }
}
async function igWorkerStorageConfig(credentials,key) {
  const values=await Promise.all([
    igWorkerCredential(credentials,key,"r2_access_key_id"),
    igWorkerCredential(credentials,key,"r2_secret_access_key"),
    igWorkerCredential(credentials,key,"r2_bucket"),
    igWorkerCredential(credentials,key,"r2_endpoint")
  ]);
  const endpoint=new URL(values[3]);
  if(endpoint.protocol!=="https:"||!values[0]||!values[1]||!values[2]) throw new Error("backblaze_config_invalid");
  return { accessKeyId:values[0],secretAccessKey:values[1],bucket:values[2],endpoint:endpoint.origin };
}
function igWorkerSha(value) { return createHash("sha256").update(value).digest("hex"); }
function igWorkerHmac(key,value) { return createHmac("sha256",key).update(value).digest(); }
function igWorkerEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
}
function igWorkerRegion(endpoint) {
  return new URL(endpoint).host.match(/^s3\.([^.]+)\.backblazeb2\.com$/i)?.[1]||"us-east-1";
}
async function igWorkerVerifyStorage(config) {
  const host=new URL(config.endpoint).host,region=igWorkerRegion(config.endpoint);
  const date=new Date().toISOString().replace(/[:-]|\.\d{3}/g,""),day=date.slice(0,8);
  const uri="/"+igWorkerEncode(config.bucket),query="list-type=2&max-keys=1",payload=igWorkerSha("");
  const signed="host;x-amz-content-sha256;x-amz-date";
  const headers="host:"+host+"\nx-amz-content-sha256:"+payload+"\nx-amz-date:"+date+"\n";
  const canonical="GET\n"+uri+"\n"+query+"\n"+headers+"\n"+signed+"\n"+payload;
  const scope=day+"/"+region+"/s3/aws4_request";
  const toSign="AWS4-HMAC-SHA256\n"+date+"\n"+scope+"\n"+igWorkerSha(canonical);
  const kd=igWorkerHmac(Buffer.from("AWS4"+config.secretAccessKey),day);
  const kr=igWorkerHmac(kd,region),ks=igWorkerHmac(kr,"s3");
  const signature=igWorkerHmac(igWorkerHmac(ks,"aws4_request"),toSign).toString("hex");
  const authorization="AWS4-HMAC-SHA256 Credential="+config.accessKeyId+"/"+scope+", SignedHeaders="+signed+", Signature="+signature;
  const response=await fetch(config.endpoint+uri+"?"+query,{
    method:"GET",headers:{Authorization:authorization,"x-amz-date":date,"x-amz-content-sha256":payload},
    signal:AbortSignal.timeout(15000)
  });
  try { await response.body?.cancel(); } catch {}
  if(!response.ok) throw new Error("backblaze_http_"+response.status);
  return {ok:true};
}
function igWorkerPresign(config,objectKey,expires=7200,method="GET") {
  const host=new URL(config.endpoint).host,region=igWorkerRegion(config.endpoint);
  const date=new Date().toISOString().replace(/[:-]|\.\d{3}/g,""),day=date.slice(0,8);
  const scope=day+"/"+region+"/s3/aws4_request";
  const uri="/"+igWorkerEncode(config.bucket)+"/"+String(objectKey).split("/").map(igWorkerEncode).join("/");
  const params=[
    ["X-Amz-Algorithm","AWS4-HMAC-SHA256"],
    ["X-Amz-Credential",config.accessKeyId+"/"+scope],
    ["X-Amz-Date",date],
    ["X-Amz-Expires",String(expires)],
    ["X-Amz-SignedHeaders","host"]
  ].map(([k,v])=>[igWorkerEncode(k),igWorkerEncode(v)]).sort((a,b)=>a[0].localeCompare(b[0]));
  const query=params.map(([k,v])=>k+"="+v).join("&");
  const canonical=method+"\n"+uri+"\n"+query+"\nhost:"+host+"\n\nhost\nUNSIGNED-PAYLOAD";
  const toSign="AWS4-HMAC-SHA256\n"+date+"\n"+scope+"\n"+igWorkerSha(canonical);
  const kd=igWorkerHmac(Buffer.from("AWS4"+config.secretAccessKey),day);
  const kr=igWorkerHmac(kd,region),ks=igWorkerHmac(kr,"s3");
  const signature=igWorkerHmac(igWorkerHmac(ks,"aws4_request"),toSign).toString("hex");
  return config.endpoint+uri+"?"+query+"&X-Amz-Signature="+signature;
}
async function igWorkerGraph(base,path,token,method="GET",params={}) {
  const url=new URL(String(path).replace(/^\/+/,""),base.replace(/\/+$/,"")+"/");
  const form=new URLSearchParams(params);
  if(method==="GET") for(const [k,v] of form.entries()) url.searchParams.set(k,v);
  const response=await fetch(url,{
    method,headers:{Authorization:"Bearer "+token,Accept:"application/json",...(method==="POST"?{"Content-Type":"application/x-www-form-urlencoded"}:{})},
    body:method==="POST"?form:undefined,cache:"no-store",signal:AbortSignal.timeout(20000)
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data?.error) {
    const code=Number(data?.error?.code||response.status);
    const error=new Error(code===190?"meta_token_expired":"meta_api_"+code);
    error.code=code;
    error.metaMessage=String(data?.error?.message||"").slice(0,160);
    throw error;
  }
  // The Instagram /me endpoint may return a single object under data[].
  // Collection endpoints (media, insights, quotas) retain their original shape.
  if(url.hostname==="graph.instagram.com"&&/\/me$/.test(url.pathname)&&Object.hasOwn(data,"data")){
    if(!Array.isArray(data.data)||data.data.length!==1||!data.data[0]||typeof data.data[0]!=="object")throw new Error("instagram_profile_response_invalid");
    return data.data[0];
  }
  return data;
}
export function igWorkerGraphBase(config={}) {
  const mode=String(config?.api_mode||"instagram_login");
  if(mode==="unified_login") return "https://graph.facebook.com/v27.0";
  if(mode==="facebook_login") return "https://graph.facebook.com/"+IG_GRAPH_VERSION;
  return "https://graph.instagram.com/"+IG_GRAPH_VERSION;
}
export function igWorkerProfilePath(config={},target={}) {
  return String(config?.api_mode||"")==="unified_login"
    ?String(target.externalId||"")+"?fields=id,username"
    :config?.source==="neon-instagram-direct-login"?"me?fields=user_id,username":"me?fields=id,user_id,username,account_type";
}
export function igWorkerAccountTypeAllowed(config={},accountType="") {
  return String(config?.api_mode||"")==="unified_login" ||
    (config?.api_mode==="instagram_login"&&config?.source==="neon-instagram-direct-login") ||
    ["BUSINESS","CREATOR","MEDIA_CREATOR"].includes(String(accountType||"").toUpperCase());
}
async function igWorkerValidateAccounts(app,credentials,key) {
  const results=[];
  for(const target of await loadInstagramTargets(app,workspaceId())) {
    try {
      const rows=await app.query(
        "select id,workspace_id,external_account_id,enabled,config from public.platform_accounts where id=$1::uuid and workspace_id=$2::uuid and platform='instagram' limit 1",
        [target.id,workspaceId()]
      );
      const account=rows[0];
      if(!account||String(account.external_account_id)!==target.externalId||
         String(account.config?.username||"").toLowerCase()!==target.username) {
        results.push({account:target.username,valid:false,error:"account_mapping_mismatch"}); continue;
      }
      const token=await igWorkerCredential(credentials,key,target.credential);
      const base=igWorkerGraphBase(account.config);
      const unified=String(account.config?.api_mode||"")==="unified_login";
      const profile=await igWorkerGraph(base,igWorkerProfilePath(account.config,target),token);
      const externalId=String(unified?profile.id:(profile.user_id||profile.id)||"");
      const username=String(profile.username||"").toLowerCase();
      const accountType=String(profile.account_type||account.config?.account_type||"").toUpperCase();
      if(externalId!==target.externalId||username!==target.username) {
        results.push({account:target.username,valid:false,error:"meta_account_identity_mismatch"}); continue;
      }
      if(!igWorkerAccountTypeAllowed(account.config,accountType)) {
        results.push({account:target.username,valid:false,error:"instagram_professional_required"}); continue;
      }
      const quota=await igWorkerGraph(base,target.externalId+"/content_publishing_limit",token,"GET",{fields:"quota_usage,config"});
      const q=Array.isArray(quota?.data)?quota.data[0]:null;
      if(!q||!Number.isFinite(Number(q.quota_usage))||!Number.isFinite(Number(q.config?.quota_total))) {
        results.push({account:target.username,valid:false,error:"instagram_publish_permission_unverified"}); continue;
      }
      results.push({account:target.username,valid:true,enabled:!!account.enabled,account_type:accountType,quota_usage:Number(q.quota_usage),quota_total:Number(q.config.quota_total)});
    } catch(error) {
      const message=String(error?.message||error);
      results.push({
        account:target.username,valid:false,
        error:message.startsWith("credential_missing:")?"credential_missing":
          message.startsWith("credential_decryption_failed:")?"credential_decryption_failed":
          message==="meta_token_expired"?"meta_token_expired":
          message.startsWith("meta_api_")?message:"instagram_validation_failed"
      });
    }
  }
  return {ok:results.length>0&&results.every(x=>x.valid),accounts:results};
}
async function igWorkerCutoff(app) {
  const rows = await app.query("select value from public.app_settings where key='neon_instagram_agenda'");
  const setting = rows[0]?.value;
  return setting?.enabled === true && Number.isFinite(Date.parse(setting.starts_at))
    ? new Date(setting.starts_at).toISOString()
    : null;
}
async function igWorkerClaim(app, worker, cutoff) {
  const targets=await loadInstagramTargets(app,workspaceId());
  if(!targets.length)return [];
  return app.query(
    `with picked as (
       select q.id from public.job_queue q
       join public.schedules s on s.id=q.schedule_id
       join public.platform_accounts pa on pa.id=s.platform_account_id
       where q.job_type='publish_reel' and q.platform='instagram' and q.status='pending'
         and q.run_at<=now() and q.locked_by is null
         and s.platform='instagram' and s.status in ('scheduled','queued','processing')
         and s.instagram_media_id is null
         and s.scheduled_at<=now()
         and (
           (s.scheduled_at >= greatest($4::timestamptz, now()-($2::text||' milliseconds')::interval)
             and s.created_at >= $4::timestamptz and q.created_at >= $4::timestamptz)
           or exists (
             select 1 from public.app_settings permit
             where permit.key='neon_instagram_manual_release'
               and permit.value->>'schedule_id'=s.id::text
               and permit.value->>'job_id'=q.id::text
               and permit.value->>'account_id'=pa.id::text
               and (permit.value->>'expires_at')::timestamptz > now()
           )
         )
         and pa.enabled and pa.id=any($1::uuid[]) and pa.workspace_id=$5::uuid
         and q.platform_account_id=pa.id
         and coalesce(q.attempts,0)<coalesce(q.max_attempts,15)
         and (q.payload->>'publish_started_at' is null or q.payload->>'instagram_media_id' is not null)
       order by q.run_at asc for update of s,q skip locked limit 4
     )
     update public.job_queue q
     set status='running',attempts=coalesce(q.attempts,0)+1,locked_at=now(),locked_by=$3,updated_at=now()
     from picked where q.id=picked.id returning q.id::text`,
    [targets.map(target=>target.id), String(IG_WORKER_GRACE_MS), worker, cutoff, workspaceId()]
  );
}
async function igWorkerRelease(app,jobId,scheduleId,payload,message,seconds,status="processing") {
  await app.query(
    "update public.job_queue set status='pending',run_at=now()+($2::text||' seconds')::interval,payload=$3::jsonb,last_error=$4,locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",
    [jobId,String(seconds),JSON.stringify(payload),message||null]
  );
  await app.query("update public.schedules set status=$2,last_error=$3,updated_at=now() where id=$1::uuid and instagram_media_id is null",
    [scheduleId,status,message||null]);
}
async function igWorkerProcessClaim(app,credentials,key,storage,jobId) {
  const rows=await app.query(
    "select q.id as job_id,q.payload,s.id as schedule_id,s.video_id,s.scheduled_at,s.status as schedule_status,s.instagram_media_id as schedule_media_id,s.instagram_calendar_caption,s.instagram_scale_caption,v.storage_provider,v.storage_path,v.media_clean_status,v.caption as video_caption,pa.id as account_id,pa.external_account_id,pa.config as account_config,pa.enabled as account_enabled,pa.workspace_id as account_workspace,pa.platform as account_platform "+
    "from public.job_queue q join public.schedules s on s.id=q.schedule_id join public.videos v on v.id=s.video_id join public.platform_accounts pa on pa.id=s.platform_account_id where q.id=$1::uuid limit 1",
    [jobId]
  );
  const job=rows[0];
  if(!job) throw new Error("claimed_job_disappeared");
  const target=instagramTarget({id:job.account_id,external_account_id:job.external_account_id,config:job.account_config,enabled:job.account_enabled});
  if(!target||job.account_workspace!==workspaceId()||job.account_platform!=="instagram")throw new Error("instagram_account_unavailable");
  const payload={...(job.payload||{})};
  if(job.schedule_media_id||job.schedule_status==="published") {
    await app.query("update public.job_queue set status='done',locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",[jobId]);
    return {schedule_id:String(job.schedule_id),state:"already_published"};
  }
  if(payload.instagram_media_id) {
    await app.query("update public.schedules set status='published',instagram_media_id=$2,published_at=coalesce(published_at,now()),last_error=null,updated_at=now() where id=$1::uuid",[job.schedule_id,String(payload.instagram_media_id)]);
    await app.query("update public.job_queue set status='done',locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",[jobId]);
    return {schedule_id:String(job.schedule_id),state:"receipt_finalized"};
  }
  if(payload.publish_started_at) {
    await app.query("update public.job_queue set status='failed',last_error='publish_confirmation_required',locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",[jobId]);
    await app.query("update public.schedules set status='failed',last_error='Publicação anterior sem confirmação; repetição bloqueada para evitar duplicação.',updated_at=now() where id=$1::uuid and instagram_media_id is null",[job.schedule_id]);
    return {schedule_id:String(job.schedule_id),state:"confirmation_required"};
  }
  if(String(job.storage_provider||"")!=="r2"||!["ready","skipped"].includes(String(job.media_clean_status||""))) throw new Error("video_storage_or_cleaning_not_ready");
  const token=await igWorkerCredential(credentials,key,target.credential);
  const base=igWorkerGraphBase(job.account_config);
  const caption=String(job.instagram_calendar_caption??job.instagram_scale_caption??job.video_caption??"").slice(0,2200);
  let container=String(payload.container_id||"");
  const newContainer = !container;
  if(newContainer) {
    const url=igWorkerPresign(storage,String(job.storage_path),7200);
    const probe=await fetch(url,{headers:{Range:"bytes=0-15"},signal:AbortSignal.timeout(15000)});
    const status=probe.status; try{await probe.body?.cancel()}catch{}
    if(!probe.ok&&status!==206) throw new Error("video_storage_http_"+status);
    const created=await igWorkerGraph(base,target.externalId+"/media",token,"POST",{
      media_type:"REELS",video_url:url,caption,share_to_feed:"false",thumb_offset:"3500"
    });
    container=String(created.id||"");
    if(!container) throw new Error("instagram_container_receipt_missing");
    payload.container_id=container; payload.container_created_at=new Date().toISOString();
    payload.platform_account_id=target.id; payload.share_to_feed=false;
    await app.query("update public.job_queue set payload=$2::jsonb,updated_at=now() where id=$1::uuid",
      [jobId, JSON.stringify(payload)]);
  }
  const readContainer = async () => {
    const state = await igWorkerGraph(base, container + "?fields=status_code,status", token);
    return String(state.status_code || "");
  };
  let code = await readContainer();
  for (let remaining = newContainer ? 3 : 0; remaining > 0 && code === "IN_PROGRESS"; remaining--) {
    await delay(10000);
    code = await readContainer();
  }
  if(code==="ERROR"||code==="EXPIRED") {
    delete payload.container_id; delete payload.container_created_at;
    await igWorkerRelease(app,jobId,job.schedule_id,payload,"instagram_container_"+code.toLowerCase(),120,"scheduled");
    return {schedule_id:String(job.schedule_id),state:"container_retry"};
  }
  if(code!=="FINISHED") {
    await igWorkerRelease(app,jobId,job.schedule_id,payload,null,60,"processing");
    return {schedule_id:String(job.schedule_id),state:"container_processing",status_code:code||"IN_PROGRESS"};
  }
  payload.publish_started_at=new Date().toISOString();
  await app.query("update public.job_queue set payload=$2::jsonb,updated_at=now() where id=$1::uuid",[jobId,JSON.stringify(payload)]);
  const published=await igWorkerGraph(base,target.externalId+"/media_publish",token,"POST",{creation_id:container});
  const mediaId=String(published.id||"");
  if(!mediaId) throw new Error("instagram_publish_receipt_missing");
  const finalPayload={...payload,instagram_media_id:mediaId,published_at:new Date().toISOString()};
  await app.query("update public.job_queue set payload=$2::jsonb,updated_at=now() where id=$1::uuid",
    [jobId, JSON.stringify(finalPayload)]);
  const media=await igWorkerGraph(base,mediaId+"?fields=id,media_type,media_product_type,caption,permalink,thumbnail_url,timestamp",token).catch(()=>({}));
  await app.query("update public.schedules set status='published',published_at=now(),instagram_media_id=$2,last_error=null,updated_at=now() where id=$1::uuid and instagram_media_id is null",[job.schedule_id,mediaId]);
  await app.query("update public.videos set status='published',platform='instagram',platform_account_id=$2::uuid,updated_at=now() where id=$1::uuid",[job.video_id,target.id]);
  await app.query("update public.job_queue set status='done',payload=$2::jsonb,locked_at=null,locked_by=null,last_error=null,updated_at=now() where id=$1::uuid",[jobId,JSON.stringify(finalPayload)]);
  const exists=await app.query("select id from public.instagram_media where ig_media_id=$1 limit 1",[mediaId]);
  const fields=[target.id,String(media.media_type||"VIDEO"),String(media.media_product_type||"REELS"),String(media.caption||caption),media.permalink||null,media.thumbnail_url||null,media.timestamp?new Date(media.timestamp).toISOString():new Date().toISOString(),JSON.stringify(media)];
  if(exists[0]) {
    await app.query("update public.instagram_media set platform_account_id=$2::uuid,media_type=$3,media_product_type=$4,caption=$5,permalink=$6,thumbnail_url=$7,posted_at=$8,raw=$9::jsonb,updated_at=now() where ig_media_id=$1",[mediaId,...fields]);
  } else {
    await app.query("insert into public.instagram_media(ig_media_id,platform_account_id,media_type,media_product_type,caption,permalink,thumbnail_url,posted_at,raw,created_at,updated_at) values($1,$2::uuid,$3,$4,$5,$6,$7,$8,$9::jsonb,now(),now())",[mediaId,...fields]);
  }
  return {schedule_id:String(job.schedule_id),state:"published",instagram_media_id:mediaId};
}
export async function runNeonInstagramWorker(req,res) {
  if(req.method!=="GET"&&req.method!=="POST") return igWorkerRespond(res,405,{ok:false,error:"method_not_allowed"});
  const url=new URL(req.url||"/","https://cloudent.invalid");
  const authorization=String(req.headers.authorization||"");
  const bearer=authorization.match(/^Bearer\s+(.+)$/i)?.[1]||"";
  const supplied=String(req.headers["x-cloudent-worker-secret"]||bearer||"");
  const expected=String(process.env.CF_NEON_WORKER_SECRET||"");
  const sharedSecretOk=igWorkerEqual(supplied,expected);
  const githubOidcOk=!sharedSecretOk&&bearer?await verifyGitHubActionsOidc(bearer):false;
  if(!sharedSecretOk&&!githubOidcOk) return igWorkerRespond(res,401,{ok:false,error:"worker_unauthorized"});
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const result = await tickNeonInstagramAgenda(String(body.mode || url.searchParams.get("mode") || "diagnose"));
  return igWorkerRespond(res, result.status, result.body);
}

export async function tickNeonInstagramAgenda(mode) {
  const respond = (status, body) => ({ status, body });
  try {
    const { app, credentials, key } = igWorkerDatabases();
    const cutoff = await igWorkerCutoff(app);
    if (mode === "diagnose") {
      const accounts = await igWorkerValidateAccounts(app, credentials, key);
      let storage;
      try { storage = await igWorkerVerifyStorage(await igWorkerStorageConfig(credentials, key)); }
      catch (error) { storage = { ok: false, error: String(error?.message || "backblaze_unavailable").split(":")[0] }; }
      const ready = accounts.ok && accounts.accounts.every(account => account.enabled) && storage.ok;
      return respond(ready ? 200 : 409, { ok: ready, mode, accounts: accounts.accounts, storage, queue_enabled: !!cutoff });
    }
    if (mode !== "run") return respond(400, { ok: false, error: "worker_mode_invalid" });
    if (!cutoff) return respond(200, { ok: true, state: "paused" });

    const claims = await igWorkerClaim(app, "neon-instagram-" + randomUUID(), cutoff);
    const processed = [];
    await Promise.all(claims.map(async claim => {
      try {
        const storage = await igWorkerStorageConfig(credentials, key);
        processed.push(await igWorkerProcessClaim(app, credentials, key, storage, claim.id));
      } catch (error) {
        const message = String(error?.message || "instagram_publish_failed").slice(0, 220);
        const [job] = await app.query(
          "select schedule_id,attempts,max_attempts,status,payload from public.job_queue where id=$1::uuid",
          [claim.id]
        );
        if (!job || job.status === "done") return;
        const unknown = !!job.payload?.publish_started_at && !job.payload?.instagram_media_id;
        const exhausted = unknown || Number(job.attempts || 0) >= Number(job.max_attempts || 15);
        const failure = unknown ? "publish_confirmation_required" : message;
        await app.query(
          "update public.job_queue set status=$2,run_at=case when $2='pending' then now()+interval '2 minutes' else run_at end,last_error=$3,locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",
          [claim.id, exhausted ? "failed" : "pending", failure]
        );
        await app.query(
          "update public.schedules set status=$2,last_error=$3,updated_at=now() where id=$1::uuid and instagram_media_id is null",
          [job.schedule_id, exhausted ? "failed" : "scheduled", failure]
        );
        processed.push({ job_id: claim.id, state: exhausted ? "failed" : "retry_scheduled", error: failure });
      }
    }));
    return respond(200, { ok: true, queue_enabled: true, claimed: claims.length, processed });
  } catch (error) {
    console.error("cloudent-instagram-worker", error?.code || error?.name || "unknown");
    return respond(503, { ok: false, error: "instagram_worker_unavailable" });
  }
}

export async function tickNeonInstagramTrials() {
  const { app, credentials, key } = igWorkerDatabases();
  if (process.env.CF_NEON_AGENDA_DIAGNOSE === "true" || !await igWorkerCutoff(app)) {
    return { ok: true, state: "paused" };
  }
  let storage;
  const state = await processNeonInstagramTrials({
    app, workspace: workspaceId(), targets: await loadInstagramTargets(app,workspaceId()), graph: igWorkerGraph,
    graphBase: igWorkerGraphBase,
    getToken: name => igWorkerCredential(credentials, key, name),
    getVideoUrl: async path => {
      storage ||= igWorkerStorageConfig(credentials, key);
      return igWorkerPresign(await storage, path, 7200);
    }
  });
  return { ok: true, ...state };
}

export async function refreshNeonInstagramDashboard(accountId = "") {
  const { app, credentials, key } = igWorkerDatabases();
  const targets=await loadInstagramTargets(app,workspaceId());
  return Promise.all(targets.filter(target => !accountId || accountId === target.id).map(async target => {
    try {
      const [account] = await app.query(
        "select external_account_id,config from public.platform_accounts where id=$1::uuid and workspace_id=$2::uuid and platform='instagram' and enabled",
        [target.id,workspaceId()]
      );
      if (String(account?.external_account_id) !== target.externalId ||
          String(account?.config?.username || "").toLowerCase() !== target.username) {
        return { account:target.username,synced:0,errors:[{ error:"account_mapping_mismatch" }] };
      }
      const base = igWorkerGraphBase(account.config);
      const token = await igWorkerCredential(credentials,key,target.credential);
      return await refreshInstagramAccountMetrics({
        app,target,graph:path => igWorkerGraph(base,path,token),profilePath:igWorkerProfilePath(account.config,target),
        unified:account.config?.api_mode === "unified_login",force:!!accountId,limit:accountId ? 6 : 10
      });
    } catch (error) {
      console.error("neon-instagram-metrics", target.username, error?.code || error?.name || "unknown");
      return { account:target.username,synced:0,errors:[{ error:"metrics_refresh_failed" }] };
    }
  }));
}

export async function runNeonGenjutsu(diagnose) {
  const { app:db,credentials,key } = igWorkerDatabases();
  const sign = (config,method,path,expires=900) => igWorkerPresign(config,path,expires,method);
  const deps = {
    db,sign,storage:() => igWorkerStorageConfig(credentials,key),
    key:() => retryNeonOperation(() => igWorkerCredential(credentials,key,"runninghub_api_key")).catch(error => {
      if (isTransientNeonError(error)) throw error;
      return null;
    }),
    gemini:() => retryNeonOperation(() => igWorkerCredential(credentials,key,"gemini_api_key")).catch(error => {
      if (isTransientNeonError(error)) throw error;
      return null;
    }),
    async verify(config,path,size) {
      const response = await fetch(sign(config,"HEAD",path),{ method:"HEAD",signal:AbortSignal.timeout(15000) });
      if (!response.ok || Number(response.headers.get("content-length")) !== size) throw new Error("storage_confirmation_failed");
    }
  };
  if (diagnose) return genjutsuReadiness(deps);
  let dedicatedFaceKey;
  deps.beforeSubmit = async userId => {
    try {
      const [waiting] = await db.query(
        `select id from public.face_swap_jobs
         where user_id=$1::uuid and hidden_at is null and status='waiting' and runninghub_task_id is null
           and meta @> '{"neon_photo":true,"provider_queue_waiting":true}'
           and meta->>'dispatch_intent' is null
         limit 1`,[userId]
      );
      if (!waiting) return;
      const separate = await (dedicatedFaceKey ||= igWorkerCredential(credentials,key,"runninghub_face_swap_api_key").catch(error => {
        if (error?.message === "credential_missing:runninghub_face_swap_api_key") return null;
        throw error;
      }));
      if (!separate) await advancePhoto(deps,userId);
    } catch (error) {
      console.warn("neon-face-swap-shared-capacity",error?.code || error?.name || "unavailable");
    }
  };
  const diagnostics = enrichGenjutsuFailures(deps).catch(error => {
    console.warn("neon-genjutsu-failure-detail",error?.code || error?.name || "unavailable");
  });
  const deadline = Date.now() + 45000;
  deps.monitorDeadline = deadline - 8000;
  let latest;
  do {
    try {
      if (!latest || latest.state === "database_unavailable") await retryNeonOperation(() => db.query("select 1"));
      latest = await advanceGenjutsuQueue(deps);
      if (latest.state === "idle") {
        const [work] = await db.query(
          `select exists(
             select 1 from public.production_jobs
             where (meta->>'neon_genjutsu'='true' or meta->>'neon_motion_v7'='true') and hidden_at is null
               and status in ('motion_waiting','uploading','queued','running')
               and next_attempt_at<=now()+interval '30 seconds'
           ) as pending`
        );
        if (!work.pending) break;
      }
    } catch (error) {
      if (!isTransientNeonError(error)) throw error;
      latest = { state:"database_unavailable" };
    }
    if (Date.now() + 10000 >= deadline) break;
    if ((latest.watched_ms || 0) < 10000) await delay(10000);
  } while (Date.now() < deadline);
  await diagnostics;
  return latest;
}

export async function tickNeonRunningHubPoints() {
  const { app,credentials,key } = igWorkerDatabases();
  const secret = await igWorkerCredential(credentials,key,"runninghub_api_key");
  await syncPoints(app,secret,runningHubRequest,runningHubCheck);
  const [row] = await app.query("select points is not null as has_points,coins is not null as has_coins,fetched_at,error from public.runninghub_balance where id=true");
  return { has_points:row?.has_points,has_coins:row?.has_coins,fetched_at:row?.fetched_at || null,available:!!row?.fetched_at && !row.error };
}

export async function tickNeonFaceSwapPhotos() {
  const { app:db,credentials,key } = igWorkerDatabases();
  let storagePromise,keyPromise,faceSwapKeyPromise;
  const dependencies = {
    db,
    storage:() => storagePromise ||= igWorkerStorageConfig(credentials,key),
    sign:(config,method,path,expires) => igWorkerPresign(config,path,expires,method),
    key:() => keyPromise ||= igWorkerCredential(credentials,key,"runninghub_api_key"),
    faceSwapKey:() => faceSwapKeyPromise ||= igWorkerCredential(credentials,key,"runninghub_face_swap_api_key").catch(error => {
      if (error?.message === "credential_missing:runninghub_face_swap_api_key") return null;
      throw error;
    })
  };
  let rounds = 0;
  for (;rounds < 4;rounds++) {
    const [next] = await db.query(
      `select j.user_id from public.face_swap_jobs j
       join public.app_members m on m.user_id=j.user_id and m.enabled and m.role='admin'
       where m.workspace_id=$1::uuid and j.hidden_at is null
         and j.meta @> '{"neon_photo":true}' and j.status in ('waiting','uploading','queued','running')
       order by (j.runninghub_task_id is not null) desc,j.created_at,j.id limit 1`,[workspaceId()]
    );
    if (!next) return { state:"idle",rounds };
    const result = await advancePhoto(dependencies,next.user_id);
    if (result?.state === "provider_capacity") return {...result,rounds:rounds+1};
    if (rounds < 3) await delay(10000);
  }
  return { state:"pending",rounds };
}

