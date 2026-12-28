import nativeLogin from "../lib/native-login.js";
import { appOrigin } from "../lib/app-origins.js";
import { hasNeonSessionCookie, neonLogin, neonSession, neonLogout, neonRequestPasswordReset, neonResetPassword, neonHealth, isNeonAdminEmail, neonSendEmailVerificationOtp, neonVerifyEmailOtp, neonSendPasswordResetOtp, neonResetPasswordOtp } from "../lib/neon-auth.js";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { instagramAccountIdValid, instagramIdValid, instagramUsername, instagramUsernameValid, instagramCredentialKey, chooseInstagramAsset } from "../lib/neon-instagram-accounts.js";
import { runningHubRequest } from "../lib/neon-runninghub-client.js";
import neonCore, { runNeonInstagramWorker, runningHubCheck } from "../lib/neon-core.js";
import { FACE_SWAP_WORKFLOW_ID, neonPhotoCharacters } from "../lib/neon-face-swap-photo.js";

function send(res,status,body){
  res.statusCode=status;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("Cache-Control","no-store");
  res.end(JSON.stringify(body));
}


const CREDENTIALS = Object.freeze({
  instagram_app_id: { provider: "instagram_meta", account: "Instagram App" },
  instagram_app_secret: { provider: "instagram_meta", account: "Instagram App" },
  meta_app_id: { provider: "instagram_meta", account: "Meta App" },
  meta_app_secret: { provider: "instagram_meta", account: "Meta App" },
  meta_config_id: { provider: "instagram_meta", account: "Meta Login Configuration" },
  meta_jujuh: { provider: "instagram_meta", account: "Jujuh" },
  meta_japinhahbr: { provider: "instagram_meta", account: "JapinhahBR" },
  r2_account_id: { provider: "backblaze_r2", account: "Backblaze R2" },
  r2_access_key_id: { provider: "backblaze_r2", account: "Backblaze R2" },
  r2_secret_access_key: { provider: "backblaze_r2", account: "Backblaze R2" },
  r2_bucket: { provider: "backblaze_r2", account: "Backblaze R2" },
  r2_endpoint: { provider: "backblaze_r2", account: "Backblaze R2" },
  runninghub_api_key: { provider: "runninghub", account: "RunningHub" },
  runninghub_face_swap_api_key: { provider: "runninghub", account: "Face Swap" },
  gemini_api_key: { provider: "gemini", account: "GENJUTSU" }
});
function credentialDb() {
  const url=String(process.env.NEON_DATABASE_URL||"").trim();
  const key=String(process.env.CF_CREDENTIALS_ENCRYPTION_KEY||"").trim();
  if(!url||! /^[a-f0-9]{64}$/i.test(key))throw new Error("credential_store_not_configured");
  return {sql:neon(url),key:Buffer.from(key,"hex")};
}
function sealCredential(value,key) {
  const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,nonce);
  const ciphertext=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);
  return {ciphertext:ciphertext.toString("base64"),nonce:nonce.toString("base64"),auth_tag:cipher.getAuthTag().toString("base64")};
}
function openCredential(row,key) {
  const decipher=createDecipheriv("aes-256-gcm",key,Buffer.from(row.nonce,"base64"));
  decipher.setAuthTag(Buffer.from(row.auth_tag,"base64"));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext,"base64")),decipher.final()]).toString("utf8");
}
function credentialSameOrigin(req) {
  const origin=String(req.headers.origin||"");
  const host=String(req.headers["x-forwarded-host"]||req.headers.host||"").split(",")[0].trim();
  if(!origin||!host)return false;
  try{return new URL(origin).host.toLowerCase()===host.toLowerCase();}catch{return false;}
}

const META_GRAPH_VERSION = "v27.0";
const INSTAGRAM_GRAPH_VERSION = "v26.0";
const INSTAGRAM_DIRECT_CALLBACK_PATH = "/instagram-oauth-callback";
const INSTAGRAM_LEGACY_CALLBACK_PATH = "/api/auth-recovery?action=instagram-oauth-callback";

// Older Instagram redirects can append '?' even when redirect_uri already
// has a query. Normalize only this exact callback action, never other routes.
function parseInstagramOAuthUrl(raw) {
  let url=new URL(raw||"/","https://cloudent.invalid");
  const action=url.searchParams.get("action")||"";
  if(url.pathname==="/api/auth-recovery"&&action.startsWith("instagram-oauth-callback?")){
    const params=new URLSearchParams(action.slice("instagram-oauth-callback?".length));
    url.searchParams.set("action","instagram-oauth-callback");
    for(const name of ["code","state","error","error_reason","error_description"]){
      for(const value of params.getAll(name))url.searchParams.append(name,value);
    }
  }
  return url;
}
// Single-object Instagram responses can be returned directly or in data[0].
// Reject multiple objects rather than accidentally linking the wrong account.
function instagramOAuthObject(data) {
  if(!data||typeof data!=="object"||Array.isArray(data))return {};
  if(Object.hasOwn(data,"data"))return Array.isArray(data.data)&&data.data.length===1&&data.data[0]&&typeof data.data[0]==="object"?data.data[0]:{};
  return data;
}
function isInstagramOAuthCallback(url) {
  return url.pathname===INSTAGRAM_DIRECT_CALLBACK_PATH||
    (url.pathname==="/api/auth-recovery"&&url.searchParams.get("action")==="instagram-oauth-callback");
}
const INSTAGRAM_DIRECT_SCOPES = "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages,instagram_business_manage_insights";
async function readInstagramDirectCredentials(sql,key) {
  const [appId,appSecret]=await Promise.all([
    readCredentialValue(sql,key,"instagram_app_id").catch(e=>{if(e.message==="credential_missing")return "";throw e}),
    readCredentialValue(sql,key,"instagram_app_secret").catch(e=>{if(e.message==="credential_missing")return "";throw e})
  ]);
  return {appId,appSecret};
}
function b64url(value) {
  return Buffer.from(value).toString("base64url");
}
function oauthStateSignature(payload, key) {
  return createHmac("sha256", key).update("cloudentflow-instagram-oauth-v1.").update(payload).digest();
}
function makeInstagramOAuthState(data, key) {
  const payload = b64url(JSON.stringify(data));
  return payload + "." + oauthStateSignature(payload, key).toString("base64url");
}
function readInstagramOAuthState(value, key) {
  try {
    const [payload, signature, extra] = String(value || "").split(".");
    if (!payload || !signature || extra) return null;
    const expected = oauthStateSignature(payload, key);
    const supplied = Buffer.from(signature, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data?.uid || !["new","reconnect"].includes(data?.mode) ||
        (data.mode==="reconnect"&&!instagramAccountIdValid(data.account_id)) ||
        (data.mode==="new"&&data.account_id) || !data?.origin || !data?.redirect_uri ||
        !Number.isFinite(Number(data.exp)) || Date.now() > Number(data.exp)) return null;
    return data;
  } catch { return null; }
}
async function readCredentialValue(sql,key,name) {
  const rows = await sql`select ciphertext,nonce,auth_tag from cloudent_private.api_credentials where credential_key=${name} limit 1`;
  if (!rows[0]) throw new Error("credential_missing");
  return openCredential(rows[0],key);
}
async function instagramGraphRequest(url, token, options={}) {
  const response = await fetch(url,{
    ...options,
    headers:{Accept:"application/json",...(options.headers||{}),Authorization:"Bearer "+token},
    cache:"no-store",
    signal:AbortSignal.timeout(15000)
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data?.error){
    const code=Number(data?.error?.code||response.status);
    const message=String(data?.error?.message||"");
    const error=new Error(code===190?"meta_token_expired":"meta_api_"+code);
    error.status=response.status;
    error.metaMessage=message.slice(0,180);
    throw error;
  }
  return data;
}
function instagramOAuthRedirect(origin,status,extra={}) {
  const url=new URL("/",origin);
  url.searchParams.set("instagram_oauth",status);
  for(const [key,value] of Object.entries(extra)) if(value!==undefined&&value!==null&&String(value)) url.searchParams.set(key,String(value));
  return url.toString();
}
async function handleInstagramOAuthStart(req,res,body) {
  if(req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});
  if(!credentialSameOrigin(req))return send(res,403,{ok:false,error:"origin_not_allowed"});
  if(!hasNeonSessionCookie(req))return send(res,401,{ok:false,error:"login_required"});
  let session;
  try{session=await neonSession(req);}catch{return send(res,503,{ok:false,error:"session_validation_unavailable"});}
  if(!session?.ok||session.access?.role!=="admin"||session.access?.user_id!==String(process.env.CF_NEON_ADMIN_LEGACY_USER_ID||"")){
    return send(res,403,{ok:false,error:"admin_only"});
  }
  const accountId=String(body.platform_account_id||"").trim();
  if(accountId&&!instagramAccountIdValid(accountId))return send(res,400,{ok:false,error:"instagram_account_not_allowed"});
  const requested=instagramUsername(body.username);
  if(requested&&!instagramUsernameValid(requested))return send(res,400,{ok:false,error:"instagram_username_invalid"});
  if(body.mother_id)return send(res,400,{ok:false,error:"instagram_scale_not_supported"});
  const mode=accountId?"reconnect":"new";
  const origin=appOrigin(req);
  const host=String(req.headers["x-forwarded-host"]||req.headers.host||"").split(",")[0].trim().toLowerCase();
  if(!origin||new URL(origin).host!==host)return send(res,400,{ok:false,error:"instagram_oauth_origin_invalid"});
  try{
    const {sql,key}=credentialDb();
    const dbUrl=String(process.env.CF_NEON_APP_DATABASE_URL||"").trim();
    if(!dbUrl)return send(res,503,{ok:false,error:"neon_core_database_not_configured"});
    const coreDb=neon(dbUrl);
    let target=null;
    if(accountId){
      const [account]=await coreDb`
        select id,external_account_id,config,workspace_id,enabled from public.platform_accounts
         where id=${accountId}::uuid and platform='instagram'
           and workspace_id=${String(process.env.CF_NEON_ADMIN_WORKSPACE_ID||"")}::uuid and enabled
         limit 1
      `;
      const username=instagramUsername(account?.config?.username);
      if(!account||!instagramIdValid(account.external_account_id)||!instagramUsernameValid(username))return send(res,409,{ok:false,error:"instagram_account_mapping_mismatch"});
      target={username,externalId:String(account.external_account_id),direct:account.config?.api_mode==="instagram_login"};
    }
    const direct=!target||target.direct;
    const redirectUri=origin+(direct?INSTAGRAM_DIRECT_CALLBACK_PATH:INSTAGRAM_LEGACY_CALLBACK_PATH);
    const {appId,appSecret,configId}=direct?await readInstagramDirectCredentials(sql,key):{
      appId:await readCredentialValue(sql,key,"meta_app_id"),
      appSecret:await readCredentialValue(sql,key,"meta_app_secret"),
      configId:await readCredentialValue(sql,key,"meta_config_id").catch(e=>{if(e.message==="credential_missing")return "";throw e})
    };
    if(!appId||!appSecret||(!direct&&!configId))return send(res,409,{ok:false,error:direct?"instagram_direct_credentials_missing":"meta_unified_login_config_missing"});
    const state=makeInstagramOAuthState({
      provider:direct?"instagram_direct_login":"meta_unified_login",
      uid:session.access.user_id,mode,account_id:accountId||null,username:target?.username||requested,
      external_id:target?.externalId||null,
      destination:body.return_page==="calendar"?"calendar":"accounts",
      origin,redirect_uri:redirectUri,exp:Date.now()+10*60*1000,
      nonce:randomBytes(18).toString("base64url")
    },key);
    if(direct){
      const auth=new URL("https://www.instagram.com/oauth/authorize");
      for(const [name,value] of Object.entries({client_id:appId,redirect_uri:redirectUri,response_type:"code",scope:INSTAGRAM_DIRECT_SCOPES,state,enable_fb_login:"false",force_reauth:"true"}))auth.searchParams.set(name,value);
      return send(res,200,{ok:true,url:auth.toString(),redirect_uri:redirectUri,provider:"instagram_direct_login"});
    }
    const auth=new URL("https://www.facebook.com/"+META_GRAPH_VERSION+"/dialog/oauth");
    auth.searchParams.set("client_id",appId);
    auth.searchParams.set("config_id",configId);
    auth.searchParams.set("redirect_uri",redirectUri);
    auth.searchParams.set("response_type","code");
    auth.searchParams.set("override_default_response_type","true");
    auth.searchParams.set("state",state);
    auth.searchParams.set("auth_type","rerequest");
    return send(res,200,{ok:true,url:auth.toString(),redirect_uri:redirectUri,provider:"meta_unified_login"});
  }catch(error){
    const code=String(error?.message||"");
    return send(res,503,{ok:false,error:code==="credential_missing"?"instagram_oauth_credentials_missing":"instagram_oauth_unavailable"});
  }
}
async function handleInstagramOAuthCallback(req,res) {
  if(req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
  const url=parseInstagramOAuthUrl(req.url);
  res.setHeader("Referrer-Policy","no-referrer");
  let key,sql,appId,appSecret,finish=null;
  try{
    ({sql,key}=credentialDb());
    const requestHost=String(req.headers["x-forwarded-host"]||req.headers.host||"").split(",")[0].trim().toLowerCase();
    const state=url.searchParams.getAll("state").length===1?readInstagramOAuthState(url.searchParams.get("state"),key):null;
    if(!state){
      const origin=appOrigin(req);
      if(new URL(origin).host.toLowerCase()!==requestHost)return send(res,400,{ok:false,error:"instagram_oauth_invalid_state"});
      res.statusCode=302;
      res.setHeader("Location",instagramOAuthRedirect(origin,"error",{reason:"invalid_state",destination:"accounts"}));
      res.setHeader("Cache-Control","no-store");
      return res.end();
    }
    const direct=state.provider==="instagram_direct_login";
    const validRedirect=state.redirect_uri===state.origin+INSTAGRAM_LEGACY_CALLBACK_PATH||
      (direct&&state.redirect_uri===state.origin+INSTAGRAM_DIRECT_CALLBACK_PATH);
    if(new URL(state.redirect_uri).host.toLowerCase()!==requestHost||
       state.origin!==new URL(state.redirect_uri).origin||!validRedirect){
      return send(res,400,{ok:false,error:"instagram_oauth_redirect_mismatch"});
    }
    finish=(status,extra={})=>{
      res.statusCode=302;
      res.setHeader("Location",instagramOAuthRedirect(state.origin,status,{...extra,destination:state.destination==="calendar"?"calendar":"accounts"}));
      res.setHeader("Cache-Control","no-store");
      res.end();
    };
    if(url.searchParams.has("error")||url.searchParams.has("error_reason")){
      return finish("cancelled");
    }
    const code=url.searchParams.getAll("code").length===1?String(url.searchParams.get("code")||""):"";
    if(!code)return finish("error",{reason:"missing_code"});
    const session=await neonSession(req).catch(()=>({ok:false}));
    if(!session.ok||session.access?.role!=="admin"||session.access?.user_id!==state.uid||
       state.uid!==String(process.env.CF_NEON_ADMIN_LEGACY_USER_ID||"")){
      return finish("error",{reason:"forbidden"});
    }
    if(state.provider&&!direct&&state.provider!=="meta_unified_login")return finish("error",{reason:"invalid_state"});
    if(state.mode==="reconnect"&&!instagramIdValid(state.external_id))return finish("error",{reason:"invalid_state"});
    if(state.username&&!instagramUsernameValid(state.username))return finish("error",{reason:"invalid_state"});
    const dbUrl=String(process.env.CF_NEON_APP_DATABASE_URL||"").trim();
    if(!dbUrl)return finish("error",{reason:"connect_failed"});
    const coreDb=neon(dbUrl),workspace=String(process.env.CF_NEON_ADMIN_WORKSPACE_ID||"");
    // A repeated callback must not consume the same one-time authorization code.
    // A success is replayed only for this authenticated user's signed OAuth nonce.
    const completionHash=typeof state.nonce==="string"&&/^[A-Za-z0-9_-]{16,64}$/.test(state.nonce)
      ?createHmac("sha256",key).update("cloudentflow-instagram-complete-v1:"+state.nonce).digest("hex"):"";
    async function completedAccount(retries=0) {
      if(!completionHash)return null;
      for(let attempt=0;attempt<=retries;attempt++){
        const [done]=await coreDb`select id,external_account_id,config->>'username' as username
          from public.platform_accounts where platform='instagram' and enabled
            and workspace_id=${workspace}::uuid and owner_user_id=${state.uid}::uuid
            and config->>'oauth_completion_hash'=${completionHash}
            and config->>'status'='connected' limit 1`;
        if(done&&instagramAccountIdValid(done.id)&&instagramIdValid(done.external_account_id)&&instagramUsernameValid(done.username)&&
           (!state.account_id||state.account_id===String(done.id))&&(!state.external_id||state.external_id===String(done.external_account_id))&&
           (!state.username||state.username===done.username)){
          return {username:done.username,account_id:String(done.id)};
        }
        if(attempt<retries)await new Promise(resolve=>setTimeout(resolve,400));
      }
      return null;
    }
    const completed=await completedAccount();
    if(completed)return finish("success",completed);
    let tokenData,token,expiresIn,profile,selected,businessIdentity={};
    if(direct){
      const {appId,appSecret}=await readInstagramDirectCredentials(sql,key);
      if(!appId||!appSecret)return finish("error",{reason:"instagram_direct_credentials_missing"});
      const form=new FormData();
      for(const [name,value] of Object.entries({client_id:appId,client_secret:appSecret,grant_type:"authorization_code",redirect_uri:state.redirect_uri,code}))form.append(name,value);
      const response=await fetch("https://api.instagram.com/oauth/access_token",{method:"POST",body:form,cache:"no-store",signal:AbortSignal.timeout(15000)});
      const shortData=instagramOAuthObject(await response.text().then(raw=>JSON.parse(raw.replace(/("user_id"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"'))).catch(()=>({})));
      const shortToken=String(shortData.access_token||""),shortId=String(shortData.user_id||"");
      if(!response.ok||!shortToken||!instagramIdValid(shortId)){
        const completed=await completedAccount(8);
        return completed?finish("success",completed):finish("error",{reason:"meta_authorization_required"});
      }
      const exchange=new URL("https://graph.instagram.com/access_token");
      for(const [name,value] of Object.entries({grant_type:"ig_exchange_token",client_secret:appSecret,access_token:shortToken}))exchange.searchParams.set(name,value);
      const longResponse=await fetch(exchange,{cache:"no-store",signal:AbortSignal.timeout(15000)});
      tokenData=instagramOAuthObject(await longResponse.json().catch(()=>({})));
      token=String(tokenData.access_token||"");expiresIn=Number(tokenData.expires_in||0);
      if(!longResponse.ok||!token||expiresIn<=0)return finish("error",{reason:"instagram_token_exchange_failed"});
      try{
        profile=instagramOAuthObject(await instagramGraphRequest("https://graph.instagram.com/"+INSTAGRAM_GRAPH_VERSION+"/me?fields=id,user_id,username,profile_picture_url,account_type",token));
      }catch{return finish("error",{reason:"meta_authorization_required"});}
      selected={id:String(profile.user_id||"")};
      if(selected.id!==shortId&&String(profile.id||"")!==shortId)return finish("error",{reason:"reconnect_account_mismatch"});
    }else{
    const [id,secret,configId]=await Promise.all([
      readCredentialValue(sql,key,"meta_app_id"),
      readCredentialValue(sql,key,"meta_app_secret"),
      readCredentialValue(sql,key,"meta_config_id").catch(error=>{if(error?.message==="credential_missing")return "";throw error})
    ]);
    appId=id;appSecret=secret;
    if(!configId)return finish("error",{reason:"meta_unified_login_config_missing"});
    if(state.mode==="reconnect"&&!instagramIdValid(state.external_id))return finish("error",{reason:"invalid_state"});
    if(state.username&&!instagramUsernameValid(state.username))return finish("error",{reason:"invalid_state"});
    const exchange=new URL("https://graph.facebook.com/"+META_GRAPH_VERSION+"/oauth/access_token");
    exchange.searchParams.set("client_id",appId);
    exchange.searchParams.set("client_secret",appSecret);
    exchange.searchParams.set("redirect_uri",state.redirect_uri);
    exchange.searchParams.set("code",code);
    const tokenResponse=await fetch(exchange,{signal:AbortSignal.timeout(15000),cache:"no-store"});
    tokenData=await tokenResponse.json().catch(()=>({}));
    token=String(tokenData?.access_token||"");
    expiresIn=Number(tokenData?.expires_in||0);
    if(!tokenResponse.ok||!token)return finish("error",{reason:"meta_authorization_required"});
    let assigned;
    try{
      businessIdentity=await instagramGraphRequest("https://graph.facebook.com/"+META_GRAPH_VERSION+"/me?fields=id,client_business_id",token);
      const endpoint="https://graph.facebook.com/"+META_GRAPH_VERSION+"/me/assigned_instagram_accounts";
      assigned=await instagramGraphRequest(endpoint+"?fields=id,username&limit=50",token).catch(()=>instagramGraphRequest(endpoint,token));
    }catch{return finish("error",{reason:"meta_instagram_assets_unavailable"});}
    const assignedAccounts=Array.isArray(assigned?.data)?assigned.data:[];
    
    if(state.mode==="reconnect"){
      if(!assignedAccounts.some(item=>String(item.id)===String(state.external_id)))return finish("error",{reason:"instagram_account_not_shared"});
      selected={id:String(state.external_id)};
    }else{
      selected=chooseInstagramAsset(assigned,state.username);
      if(selected.error&&state.username&&assignedAccounts.length>1&&assignedAccounts.length<=10&&!assigned?.paging?.next&&assignedAccounts.some(item=>!item.username)){
        const resolved=await Promise.all(assignedAccounts.filter(item=>instagramIdValid(item.id)).map(item=>instagramGraphRequest("https://graph.facebook.com/"+META_GRAPH_VERSION+"/"+item.id+"?fields=id,username",token).catch(()=>null)));
        selected=chooseInstagramAsset({data:resolved.filter(Boolean)},state.username);
      }
      if(selected.error)return finish("error",{reason:selected.error});
    }
    
    try{
      const endpoint="https://graph.facebook.com/"+META_GRAPH_VERSION+"/"+selected.id;
      profile=await instagramGraphRequest(endpoint+"?fields=id,username,profile_picture_url",token).catch(()=>instagramGraphRequest(endpoint+"?fields=id,username",token));
    }catch{return finish("error",{reason:"meta_authorization_required"});}

    }
    const username=instagramUsername(profile.username),externalId=String(direct?profile.user_id:profile.id||"");
    if(externalId!==selected.id||!instagramIdValid(externalId)||!instagramUsernameValid(username)||
       (state.external_id&&externalId!==state.external_id)||(state.username&&username!==state.username))return finish("error",{reason:"reconnect_account_mismatch"});
    let accountId;
    if(state.mode==="new"){
      const [existing]=await coreDb`select id from public.platform_accounts where platform='instagram' and external_account_id=${externalId} limit 1`;
      if(existing){const completed=await completedAccount();return completed?finish("success",completed):finish("error",{reason:"instagram_account_already_registered"});}
      accountId=randomUUID();
    }else{
      const [existing]=await coreDb`select id from public.platform_accounts
        where id=${state.account_id}::uuid and workspace_id=${workspace}::uuid and platform='instagram'
          and external_account_id=${externalId} and enabled limit 1`;
      if(!existing)return finish("error",{reason:"instagram_account_mapping_mismatch"});
      accountId=String(existing.id);
    }
    const target={key:instagramCredentialKey(accountId,externalId),username,externalId};
    const sealed=sealCredential(token,key);
    await sql`
      insert into cloudent_private.api_credentials
        (credential_key,provider,account_label,ciphertext,nonce,auth_tag,updated_at)
      values
        (${target.key},'instagram_meta',${target.username},${sealed.ciphertext},${sealed.nonce},${sealed.auth_tag},now())
      on conflict (credential_key) do update set
        provider=excluded.provider,account_label=excluded.account_label,
        ciphertext=excluded.ciphertext,nonce=excluded.nonce,auth_tag=excluded.auth_tag,updated_at=now()
    `;
    const config={
      status:"connected",api_mode:direct?"instagram_login":"unified_login",source:direct?"neon-instagram-direct-login":"neon-meta-unified-login",
      connection:"oauth_login",username:target.username,instagram_user_id:target.externalId,
      ...(completionHash?{oauth_completion_hash:completionHash}:{}),
      client_business_id:businessIdentity.client_business_id||null,
      token_type:tokenData.token_type||null,token_expires_in:expiresIn||null,
      token_expires_at:expiresIn>0?new Date(Date.now()+expiresIn*1000).toISOString():null,
      token_storage:"neon_encrypted_vault",last_token_verified_at:new Date().toISOString(),
      ...(direct&&profile.account_type?{account_type:String(profile.account_type).toUpperCase()}:{}),
      profile_picture_url:typeof profile.profile_picture_url==="string"&&profile.profile_picture_url.startsWith("https://")?profile.profile_picture_url:null
    };
    const changed=state.mode==="new"?await coreDb`
      insert into public.platform_accounts(id,platform,external_account_id,account_label,enabled,config,workspace_id,owner_user_id)
      values(${accountId}::uuid,'instagram',${target.externalId},${target.username},true,${JSON.stringify(config)}::jsonb,${workspace}::uuid,${state.uid}::uuid)
      on conflict (platform,external_account_id) do nothing
      returning id
    `:await coreDb`
      update public.platform_accounts set account_label=${target.username},
        config=coalesce(config,'{}'::jsonb)||${JSON.stringify(config)}::jsonb,updated_at=now()
      where id=${accountId}::uuid and workspace_id=${workspace}::uuid and platform='instagram'
        and external_account_id=${target.externalId} and enabled
      returning id
    `;
    if(!changed[0]){const completed=await completedAccount();return completed?finish("success",completed):finish("error",{reason:"connect_failed"});}
    const currentIntegration=await coreDb`
      select enabled,external_account_id from public.integrations where provider='instagram' limit 1
    `;
    if(!currentIntegration[0]?.enabled||String(currentIntegration[0]?.external_account_id||"")===target.externalId){
      await coreDb`
        insert into public.integrations
          (provider,enabled,account_label,external_account_id,config,last_verified_at,updated_at)
        values
          ('instagram',true,${target.username},${target.externalId},${JSON.stringify({...config,platform_account_id:accountId})}::jsonb,now(),now())
        on conflict (provider) do update set
          enabled=true,account_label=excluded.account_label,
          external_account_id=excluded.external_account_id,config=excluded.config,
          last_verified_at=now(),updated_at=now()
      `;
    }
    return finish("success",{username:target.username,account_id:accountId});
  }catch(error){
    console.error("neon-instagram-oauth-callback","operation_failed");
    if(finish)return finish("error",{reason:"connect_failed"});
    return send(res,503,{ok:false,error:"instagram_oauth_callback_failed"});
  }
}
async function handleCredentials(req,res) {
  if(!["GET","POST"].includes(req.method))return send(res,405,{ok:false,error:"method_not_allowed"});
  if(!hasNeonSessionCookie(req))return send(res,401,{ok:false,error:"login_required"});
  try{
    const session=await neonSession(req);
    if(!session.ok||session.access?.role!=="admin")return send(res,403,{ok:false,error:"admin_only"});
    if(session.cookies?.length)res.setHeader("Set-Cookie",session.cookies);
  }catch{return send(res,503,{ok:false,error:"session_validation_unavailable"});}
  if(req.method==="POST"&&!credentialSameOrigin(req))return send(res,403,{ok:false,error:"origin_not_allowed"});
  try{
    const {sql,key}=credentialDb();
    if(req.method==="GET"){
      const rows=await sql`select credential_key,provider,account_label,ciphertext,nonce,auth_tag,updated_at from cloudent_private.api_credentials`;
      const status={};
      for(const name of Object.keys(CREDENTIALS))status[name]={configured:false,valid:false,updated_at:null};
      for(const row of rows){
        if(!Object.prototype.hasOwnProperty.call(CREDENTIALS,row.credential_key))continue;
        try{const value=openCredential(row,key);status[row.credential_key]={configured:!!value,valid:!!value,updated_at:row.updated_at};}
        catch{status[row.credential_key]={configured:true,valid:false,updated_at:row.updated_at};}
      }
      return send(res,200,{ok:true,backend:"neon",connected:true,credentials:status});
    }
    const body=req.body&&typeof req.body==="object"?req.body:{};
    const credentialKey=String(body.key||"");
    const secret=typeof body.secret==="string"?body.secret.trim():"";
    const meta=CREDENTIALS[credentialKey];
    if(!meta)return send(res,400,{ok:false,error:"invalid_credential_type"});
    if(secret.length<8||secret.length>8192)return send(res,400,{ok:false,error:"invalid_secret_length"});
    if(credentialKey==="runninghub_api_key"&&!(await runningHubCheck(secret))){
      return send(res,400,{ok:false,error:"runninghub_api_key_rejected"});
    }
    if(credentialKey==="runninghub_face_swap_api_key"){
      const rows=await sql`select credential_key,ciphertext,nonce,auth_tag from cloudent_private.api_credentials
        where credential_key in ('runninghub_api_key','runninghub_face_swap_api_key')`;
      const main=rows.find(row=>row.credential_key==="runninghub_api_key");
      if(main&&openCredential(main,key)===secret)return send(res,409,{ok:false,error:"Use uma chave de uma conta ou capacidade separada do GENJUTSU."});
      const existing=rows.find(row=>row.credential_key===credentialKey);
      if(existing&&openCredential(existing,key)!==secret){
        const coreUrl=String(process.env.CF_NEON_APP_DATABASE_URL||"").trim();
        if(!coreUrl)return send(res,503,{ok:false,error:"neon_core_database_not_configured"});
        const app=neon(coreUrl);
        const [active]=await app`select exists(
          select 1 from public.face_swap_jobs where hidden_at is null and meta->>'neon_photo'='true'
          and status in ('uploading','queued','running') and
          (meta->>'runninghub_credential'='face_swap' or (status='uploading' and runninghub_task_id is null))
        ) as pending`;
        if(active.pending)return send(res,409,{ok:false,error:"Aguarde o Face Swap em andamento antes de trocar esta chave."});
      }
      const [account,graph]=await Promise.all([
        runningHubCheck(secret),
        runningHubRequest(secret,"/api/openapi/getJsonApiFormat",{workflowId:FACE_SWAP_WORKFLOW_ID,apiKey:secret})
      ]);
      if(!account||Number(graph?.code)!==0)return send(res,400,{ok:false,error:"A chave precisa ter acesso ao workflow do Face Swap no RunningHub."});
    }
    const sealed=sealCredential(secret,key);
    await sql`insert into cloudent_private.api_credentials (credential_key,provider,account_label,ciphertext,nonce,auth_tag,updated_at)
      values (${credentialKey},${meta.provider},${meta.account},${sealed.ciphertext},${sealed.nonce},${sealed.auth_tag},now())
      on conflict (credential_key) do update set provider=excluded.provider,account_label=excluded.account_label,
      ciphertext=excluded.ciphertext,nonce=excluded.nonce,auth_tag=excluded.auth_tag,updated_at=now()`;
    return send(res,200,{ok:true,saved:true,key:credentialKey,encrypted:true});
  }catch(error){
    console.error("cloudent-credential-store",error?.message==="credential_store_not_configured"?"configuration_missing":"operation_failed");
    return send(res,503,{ok:false,error:"credential_store_unavailable"});
  }
}

export default async function handler(req,res){
  if(req.method==="OPTIONS"){
    res.statusCode=204;
    res.setHeader("Cache-Control","no-store");
    return res.end();
  }

  const requestUrl=parseInstagramOAuthUrl(req.url);
  if(isInstagramOAuthCallback(requestUrl))return handleInstagramOAuthCallback(req,res);
  const action=String(requestUrl.searchParams.get("action")||"").trim();
  if(action==="credentials")return handleCredentials(req,res);
  if(action==="instagram-worker")return runNeonInstagramWorker(req,res);
  if(action==="instagram-oauth-start")return handleInstagramOAuthStart(req,res,req.body&&typeof req.body==="object"?req.body:{});
  if(action==="core")return neonCore(req,res);
  if(action==="app"){
    if(req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
    // Do not fetch this deployment's own index.html from inside a serverless
    // function: preview deployments are protected and the server-side fetch
    // does not carry the browser's Vercel share authorization. That returned
    // Vercel's "Skip content" access page instead of the CloudentFlow shell.
    // The browser already passed the protection gate, so return it to the
    // same-origin root and let Vercel serve the static app directly.
    res.statusCode=303;
    res.setHeader("Location","/");
    res.setHeader("Cache-Control","no-store, max-age=0");
    return res.end();
  }
  if(["form","form-login","owner-link"].includes(action))return nativeLogin(req,res,handler);
  if(["login","logout","session","recover","password"].includes(action)&&req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});

  if(action==="health"&&req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
  if(["login","logout","session","recover","password"].includes(action)&&req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});

  const body=req.body&&typeof req.body==="object"?req.body:{};

  const otpActions=["otp-send-verification","otp-verify-email","otp-send-password-reset","otp-reset-password"];
  if(otpActions.includes(action)){
    if(req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});
    if(!credentialSameOrigin(req))return send(res,403,{ok:false,error:"origin_not_allowed"});
    const email=String(body.email||"").trim();
    if(!isNeonAdminEmail(email))return send(res,404,{ok:false,error:"not_found"});
    try{
      let result;
      if(action==="otp-send-verification"){
        result=await neonSendEmailVerificationOtp(email);
      }else if(action==="otp-verify-email"){
        const otp=String(body.otp||"").trim();
        if(!/^\d{6,8}$/.test(otp))return send(res,400,{ok:false,error:"invalid_code"});
        result=await neonVerifyEmailOtp(email,otp);
      }else if(action==="otp-send-password-reset"){
        result=await neonSendPasswordResetOtp(email);
      }else{
        const otp=String(body.otp||"").trim();
        const password=String(body.password||"");
        if(!/^\d{6,8}$/.test(otp)||password.length<8||password.length>128)
          return send(res,400,{ok:false,error:"invalid_reset_data"});
        result=await neonResetPasswordOtp(email,otp,password);
      }
      return send(res,result.ok?200:(result.status||503),{ok:!!result.ok,error:result.error||null});
    }catch{
      return send(res,503,{ok:false,error:"neon_auth_unavailable"});
    }
  }

  if(action==="health"){
    const databaseUrl=String(process.env.CF_NEON_APP_DATABASE_URL||"").trim();
    const [auth,database,photoAssets]=await Promise.all([
      neonHealth(),
      databaseUrl
        ? Promise.resolve().then(()=>neon(databaseUrl)`select id from public.workspaces limit 0`).then(()=>true,()=>false)
        : false,
      neonPhotoCharacters().then(items=>items.length===2,()=>false)
    ]);
    const ok=auth.ok&&database;
    return send(res,ok?200:503,{
      ok,backend:"neon",auth:auth.ok?"reachable":"unavailable",
      database:database?"reachable":"unavailable",face_swap_assets:photoAssets?"ready":"unavailable",
      error:ok?null:!auth.ok?"neon_auth_unavailable":"neon_core_database_unavailable"
    });
  }

  if(action==="login"){
    try{
      const result=await neonLogin(String(body.email||""),String(body.password||""));
      if(!result.ok)return send(res,result.status||503,{ok:false,error:result.error||"neon_auth_unavailable"});
      res.setHeader("Set-Cookie",result.cookies);
      return send(res,200,{ok:true,session:result.session,user_id:result.access.user_id,email:result.access.email,role:result.access.role,workspace_id:result.access.workspace_id,expires_at:result.access.expires_at});
    }catch{return send(res,503,{ok:false,error:"neon_auth_unavailable"});}
  }

  if(action==="session"){
    if(!hasNeonSessionCookie(req))return send(res,401,{ok:false,error:"invalid_session"});
    try{
      const result=await neonSession(req);
      if(!result.ok)return send(res,result.status||401,{ok:false,error:result.error||"invalid_session"});
      res.setHeader("Set-Cookie",result.cookies);
      return send(res,200,result.access);
    }catch{return send(res,503,{ok:false,error:"neon_auth_unavailable"});}
  }

  if(action==="logout"){
    if(!hasNeonSessionCookie(req)){
      res.setHeader("Set-Cookie",["cf_access=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0","cf_owner_refresh=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"]);
      return send(res,200,{ok:true});
    }
    try{
      const result=await neonLogout(req);
      res.setHeader("Set-Cookie",result.cookies);
      return send(res,result.status||200,{ok:!!result.ok});
    }catch{return send(res,503,{ok:false,error:"neon_auth_unavailable"});}
  }

  if(action==="recover"){
    const email=String(body.email||"").trim();
    if(!email)return send(res,400,{ok:false,error:"invalid_email"});
    try{
      const origin=appOrigin(req);
      let redirectTo=origin+"/recuperar-acesso.html";
      try{
        const referer=new URL(String(req.headers.referer||""),origin);
        const refShare=referer.origin===origin?referer.searchParams.get("_vercel_share"):"";
        const bodyShare=typeof body.shareToken==="string"&&/^[A-Za-z0-9_-]{16,128}$/.test(body.shareToken)?body.shareToken:"";
        const share=bodyShare||refShare||"";
        if(share)redirectTo+="?_vercel_share="+encodeURIComponent(share);
      }catch{}
      const result=await neonRequestPasswordReset(email,redirectTo);
      return send(res,result.ok?200:(result.status||503),{ok:!!result.ok,error:result.error||null,backend:"neon"});
    }catch{return send(res,503,{ok:false,error:"recovery_unavailable"});}
  }

  if(action==="password"&&typeof body.token==="string"&&body.token&&typeof body.password==="string"){
    try{
      const result=await neonResetPassword(body.password,body.token);
      return send(res,result.ok?200:(result.status||400),{ok:!!result.ok,error:result.error||null,backend:"neon"});
    }catch{return send(res,503,{ok:false,error:"reset_failed"});}
  }

  return send(res,404,{ok:false,error:"not_found"});

}

