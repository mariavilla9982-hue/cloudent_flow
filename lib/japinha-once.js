import {neon} from "@neondatabase/serverless";
import {createDecipheriv,createHash,createHmac,createPublicKey,verify as verifySignature,randomUUID,timingSafeEqual} from "node:crypto";
const IG_GRAPH_VERSION="v26.0";
const JOB="2cf8ba89-01d9-41e5-8171-a9154f55ce74", SCHEDULE="9383b83a-8db6-4650-9b3c-1bcbd35011cb", ACCOUNT="baab42af-479d-4501-88d6-598be5c4e768", EXTERNAL="17841455919963997";
const DUE="2026-12-13T10:30:00.000Z", START=Date.parse(DUE), END=START+60000, PREP=START-90*60000;
const HOST="ep-plain-meadow-amw64r35";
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
    const expectedWorkflow="mariavilla9982-hue/cloudent_flow/.github/workflows/cloudentflow-japinha-once.yml@refs/heads/main";
    if(claims.iss!=="https://token.actions.githubusercontent.com"||
       !audience.includes("cloudentflow-japinha-once")||
       claims.repository!=="mariavilla9982-hue/cloudent_flow"||
       claims.repository_owner!=="mariavilla9982-hue"||
       claims.ref!=="refs/heads/main"||
       claims.workflow_ref!==expectedWorkflow||
       !["schedule","workflow_dispatch","push"].includes(claims.event_name)||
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


async function igWorkerCredential(sql,key,name) {
  const rows=await sql.query("select ciphertext,nonce,auth_tag from cloudent_private.api_credentials where credential_key=$1 limit 1",[name]);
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
  return {ok:true,bucket:config.bucket};
}
function igWorkerPresign(config,objectKey,expires=7200) {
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
  const canonical="GET\n"+uri+"\n"+query+"\nhost:"+host+"\n\nhost\nUNSIGNED-PAYLOAD";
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
    :"me?fields=id,user_id,username,account_type";
}
export function igWorkerAccountTypeAllowed(config={},accountType="") {
  return String(config?.api_mode||"")==="unified_login" ||
    ["BUSINESS","CREATOR","MEDIA_CREATOR"].includes(String(accountType||"").toUpperCase());
}

function reply(res,status,body){res.statusCode=status;res.setHeader("Content-Type","application/json");res.setHeader("Cache-Control","no-store");res.end(JSON.stringify(body));}
function dbs(){
 const appUrl=process.env.CF_NEON_APP_DATABASE_URL||"", credUrl=process.env.NEON_DATABASE_URL||"", hex=process.env.CF_CREDENTIALS_ENCRYPTION_KEY||"";
 if(!appUrl||!credUrl||!/^[0-9a-f]{64}$/i.test(hex))throw Error("missing_environment");
 const h=new URL(appUrl).hostname;
 if(![HOST+".c-5.us-east-1.aws.neon.tech",HOST+"-pooler.c-5.us-east-1.aws.neon.tech"].includes(h))throw Error("wrong_neon_branch");
 return {app:neon(appUrl),credentials:neon(credUrl),key:Buffer.from(hex,"hex")};
}
const params=[JOB,SCHEDULE,ACCOUNT,DUE,EXTERNAL];
const condition="q.id=$1::uuid and q.schedule_id=$2::uuid and q.platform_account_id=$3::uuid and q.run_at=$4::timestamptz and q.platform='instagram' and q.job_type='publish_reel' and s.id=q.schedule_id and s.platform_account_id=$3::uuid and s.scheduled_at=$4::timestamptz and s.platform='instagram' and pa.id=$3::uuid and pa.enabled=true and pa.external_account_id=$5 and lower(pa.config->>'username')='japinhahbr'";
async function lookup(app){
 const rows=await app.query("select q.status,q.attempts,q.locked_by,q.payload,s.status schedule_status,s.instagram_media_id,s.published_at,s.video_id,s.instagram_calendar_caption,s.instagram_scale_caption,v.caption,v.storage_provider,v.storage_path,v.media_clean_status,pa.config from public.job_queue q join public.schedules s on s.id=q.schedule_id join public.platform_accounts pa on pa.id=s.platform_account_id join public.videos v on v.id=s.video_id where "+condition,params);
 if(rows.length!==1)throw Error("target_job_not_found");
 return rows[0];
}
function eligible(j){return j.status==="pending"&&j.schedule_status==="scheduled"&&!j.locked_by&&!j.instagram_media_id&&!j.published_at&&!j.payload?.publish_started_at&&!j.payload?.instagram_media_id&&Number(j.attempts||0)===0;}
async function validate(j,credentials,key){
 if(j.storage_provider!=="r2"||!["ready","skipped"].includes(j.media_clean_status)||!j.storage_path)throw Error("video_not_ready");
 const token=await igWorkerCredential(credentials,key,"meta_japinhahbr"), base=igWorkerGraphBase(j.config);
 const profile=await igWorkerGraph(base,igWorkerProfilePath(j.config,{externalId:EXTERNAL}),token);
 const external=String(j.config?.api_mode==="unified_login"?profile.id:(profile.user_id||profile.id)||"");
 if(external!==EXTERNAL||String(profile.username||"").toLowerCase()!=="japinhahbr"||!igWorkerAccountTypeAllowed(j.config,profile.account_type||j.config?.account_type))throw Error("account_identity_mismatch");
 const quota=await igWorkerGraph(base,EXTERNAL+"/content_publishing_limit",token,"GET",{fields:"quota_usage,config"});
 const q=quota?.data?.[0];if(!q||!Number.isFinite(Number(q.quota_usage))||!Number.isFinite(Number(q.config?.quota_total))||Number(q.quota_usage)>=Number(q.config.quota_total))throw Error("publish_quota_unverified");
 const storage=await igWorkerStorageConfig(credentials,key);
 const url=igWorkerPresign(storage,j.storage_path,7200);
 const response=await fetch(url,{headers:{Range:"bytes=0-15"},signal:AbortSignal.timeout(15000)});
 try{await response.body?.cancel()}catch{}
 if(!response.ok)throw Error("video_storage_unavailable");
 return {token,base,url};
}
export default async function japinhaOnce(req,res){
 if(req.method!=="GET")return reply(res,405,{ok:false});
 const mode=new URL(req.url,"https://cloudent.invalid").searchParams.get("mode")||"diagnose";
 const bearer=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
 if(!(await verifyGitHubActionsOidc(bearer)))return reply(res,401,{ok:false,error:"unauthorized"});
 try{
  const {app,credentials,key}=dbs(), j=await lookup(app);
  if(j.status==="done"||j.instagram_media_id||j.published_at)return reply(res,200,{ok:true,state:"already_published"});
  if(!eligible(j))return reply(res,409,{ok:false,error:"job_not_eligible"});
  if(mode==="diagnose"){
   await validate(j,credentials,key);
   return reply(res,200,{ok:true,state:"ready",database:"neon-staging",container_prepared:!!j.payload?.container_id});
  }
  if(mode==="prepare"){
   if(Date.now()<PREP||Date.now()>=START)return reply(res,409,{ok:false,error:"outside_preparation_window"});
   if(j.payload?.container_id){
    const token=await igWorkerCredential(credentials,key,"meta_japinhahbr");
    const state=await igWorkerGraph(igWorkerGraphBase(j.config),j.payload.container_id+"?fields=status_code",token);
    return reply(res,200,{ok:true,state:String(state.status_code||"unknown")});
   }
   const {token,base,url}=await validate(j,credentials,key);
   const lock="japinha-prep-"+randomUUID();
   const claimed=await app.query("update public.job_queue q set locked_by=$6,locked_at=now(),updated_at=now() from public.schedules s,public.platform_accounts pa where "+condition+" and q.status='pending' and s.status='scheduled' and q.locked_by is null and s.instagram_media_id is null and s.published_at is null and coalesce(q.attempts,0)=0 and q.payload->>'container_id' is null and q.payload->>'publish_started_at' is null and now()<$4::timestamptz returning q.id",[...params,lock]);
   if(!claimed.length)return reply(res,409,{ok:false,error:"claim_conflict"});
   try{
    const created=await igWorkerGraph(base,EXTERNAL+"/media",token,"POST",{media_type:"REELS",video_url:url,caption:String(j.instagram_calendar_caption??j.instagram_scale_caption??j.caption??"").slice(0,2200),share_to_feed:"false",thumb_offset:"3500"});
    if(!created.id)throw Error("container_receipt_missing");
    await app.query("update public.job_queue set payload=coalesce(payload,'{}'::jsonb)||jsonb_build_object('container_id',$2::text,'container_created_at',now()),locked_by=null,locked_at=null,updated_at=now() where id=$1::uuid and locked_by=$3",[JOB,String(created.id),lock]);
    return reply(res,200,{ok:true,state:"container_created"});
   }catch(e){
    await app.query("update public.job_queue set locked_by=null,locked_at=null,updated_at=now() where id=$1::uuid and locked_by=$2",[JOB,lock]);
    throw e;
   }
  }
  if(mode!=="publish")return reply(res,400,{ok:false,error:"invalid_mode"});
  if(Date.now()<START||Date.now()>=END)return reply(res,409,{ok:false,error:"outside_publication_minute"});
  if(!j.payload?.container_id)return reply(res,409,{ok:false,error:"container_not_prepared"});
  const token=await igWorkerCredential(credentials,key,"meta_japinhahbr"),base=igWorkerGraphBase(j.config);
  const state=await igWorkerGraph(base,j.payload.container_id+"?fields=status_code",token);
  if(state.status_code!=="FINISHED")return reply(res,409,{ok:false,error:"container_not_ready"});
  const lock="japinha-publish-"+randomUUID();
  const claimed=await app.query("update public.job_queue q set status='running',attempts=1,locked_at=now(),locked_by=$6,payload=coalesce(q.payload,'{}'::jsonb)||jsonb_build_object('publish_started_at',now()),updated_at=now() from public.schedules s,public.platform_accounts pa where "+condition+" and q.status='pending' and s.status='scheduled' and q.locked_by is null and s.instagram_media_id is null and s.published_at is null and coalesce(q.attempts,0)=0 and q.payload->>'container_id'=$7 and q.payload->>'publish_started_at' is null and q.payload->>'instagram_media_id' is null and now()>=$4::timestamptz and now()<$4::timestamptz+interval '1 minute' returning q.id",[...params,lock,String(j.payload.container_id)]);
  if(!claimed.length)return reply(res,409,{ok:false,error:"claim_conflict"});
  try{
   if(Date.now()<START||Date.now()>=END)throw Error("publication_window_closed");
   const published=await igWorkerGraph(base,EXTERNAL+"/media_publish",token,"POST",{creation_id:j.payload.container_id});
   if(!published.id)throw Error("publish_receipt_missing");
   const mediaId=String(published.id);
   await app.query("with receipt as (update public.job_queue set status='done',payload=payload||jsonb_build_object('instagram_media_id',$2::text,'published_at',now()),locked_at=null,locked_by=null,last_error=null,updated_at=now() where id=$1::uuid and locked_by=$3 returning schedule_id), finalized as (update public.schedules s set status='published',published_at=now(),instagram_media_id=$2,last_error=null,updated_at=now() from receipt r where s.id=r.schedule_id returning s.video_id) update public.videos v set status='published',updated_at=now() from finalized f where v.id=f.video_id",[JOB,mediaId,lock]);
   return reply(res,200,{ok:true,state:"published"});
  }catch(e){
   await app.query("update public.job_queue set status='failed',last_error='publication_confirmation_required',locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid and locked_by=$2",[JOB,lock]);
   return reply(res,409,{ok:false,error:"publication_confirmation_required"});
  }
 }catch(e){
  const raw=String(e?.message||"unknown");
  const safe=/^(missing_environment|wrong_neon_branch|target_job_not_found|job_not_eligible|video_not_ready|account_identity_mismatch|publish_quota_unverified|video_storage_unavailable|meta_token_expired|meta_api_\d+|credential_missing:[a-z_]+|credential_decryption_failed:[a-z_]+|container_receipt_missing)$/.test(raw)?raw:"worker_error";
  console.error("japinha-once",safe);
  return reply(res,409,{ok:false,error:safe});
 }
}
