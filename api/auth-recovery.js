import { neon } from "@neondatabase/serverless";
import { supabaseConfig } from "../lib/supabase-config.js";
import nativeLogin from "../lib/native-login.js";
import { appOrigin, sameAppOrigin } from "../lib/app-origins.js";
import { verifySession } from "../lib/owner-session.js";

function send(res,status,body){
  res.statusCode=status;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("Cache-Control","no-store");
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
async function memberAccess(userId){
  if(!/^[0-9a-f-]{36}$/i.test(String(userId||"")))return null;
  const sql=neonClient();
  const result=await sql.query(
    "SELECT user_id::text, role, workspace_id::text FROM public.app_members WHERE user_id=$1::uuid AND enabled IS TRUE LIMIT 1",
    [userId]
  );
  const rows=Array.isArray(result)?result:(result?.rows||[]);
  const row=rows[0];
  if(!row||!["admin","x_user"].includes(row.role)||!row.workspace_id)return null;
  return {ok:true,user_id:row.user_id,role:row.role,workspace_id:row.workspace_id};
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
function tokenExpiry(token){
  try{
    const part=String(token||"").split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
    const claims=JSON.parse(Buffer.from(part,"base64").toString("utf8"));
    return Number.isFinite(Number(claims.exp))?new Date(Number(claims.exp)*1000).toISOString():null;
  }catch{return null}
}
async function verifyAuthSession(config,token){
  if(!token)return {status:401,error:"invalid_session"};
  let upstream;
  try{upstream=await authFetch(config,"/user",{token})}
  catch{return {status:503,error:"auth_service_unavailable"}}
  if(!upstream.response.ok||!upstream.payload?.id)return {status:401,error:"invalid_session"};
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
  let access;
  try{access=await memberAccess(upstream.payload.user?.id)}
  catch{return {status:503,payload:{ok:false,error:"neon_membership_unavailable"}}}
  if(!access)return {status:403,payload:{ok:false,error:"forbidden"}};
  return {status:200,payload:{ok:true,session:upstream.payload,role:access.role,workspace_id:access.workspace_id}};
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
  if(["form","form-login","owner-link"].includes(action))return nativeLogin(req,res,handler);
  if(!["health","login","logout","session","recover","password"].includes(action))return send(res,404,{ok:false,error:"not_found"});
  if(action==="health"&&req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
  if(action!=="health"&&req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});
  if(req.method==="POST"&&req.headers.origin&&!sameAppOrigin(req))return send(res,403,{ok:false,error:"forbidden_origin"});
  let config;
  try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"});}
  let body;
  try{body=jsonBody(req)}catch{return send(res,413,{ok:false,error:"invalid_request"});}
  if(action==="health"){
    try{
      const auth=await authFetch(config,"/health");
      const sql=neonClient();
      await sql.query("SELECT 1 AS ok");
      if(!auth.response.ok)return send(res,503,{ok:false,auth:false,neon:true});
      return send(res,200,{ok:true,auth:true,neon:true});
    }catch{return send(res,503,{ok:false,auth:false,neon:false});}
  }
  if(action==="login"){
    const result=await login(config,body);
    if(result.status===200&&result.payload?.session?.access_token){
      res.setHeader("Set-Cookie","cf_access="+encodeURIComponent(result.payload.session.access_token)+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600");
    }
    return send(res,result.status,result.payload);
  }
  if(action==="session"){
    const token=String(req.headers.authorization||"").replace(/^Bearer\\s+/i,"").trim();
    const proof=await verifyAuthSession(config,token);
    return send(res,proof.status,proof.status===200?proof.access:{ok:false,error:proof.error});
  }
  if(action==="logout"){
    const token=String(req.headers.authorization||"").replace(/^Bearer\\s+/i,"").trim();
    if(token){
      try{await authFetch(config,"/logout",{method:"POST",token})}catch{}
    }
    res.setHeader("Set-Cookie","cf_access=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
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
    const token=String(req.headers.authorization||"").replace(/^Bearer\\s+/i,"").trim();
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
