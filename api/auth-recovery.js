import { supabaseConfig } from "../lib/supabase-config.js";
import nativeLogin from "../lib/native-login.js";
import { appOrigin } from "../lib/app-origins.js";
import { hasNeonSessionCookie, isNeonAdminEmail, neonLogin, neonSession, neonLogout, neonRequestPasswordReset, neonResetPassword } from "../lib/neon-auth.js";

function send(res,status,body){
  res.statusCode=status;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("Cache-Control","no-store");
  res.end(JSON.stringify(body));
}

export default async function handler(req,res){
  if(req.method==="OPTIONS"){
    res.statusCode=204;
    res.setHeader("Cache-Control","no-store");
    return res.end();
  }

  const action=String(new URL(req.url||"/","https://cloudent.invalid").searchParams.get("action")||"").trim();
  if(action==="app"){
    if(req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
    try{
      // Public shell only, just like /. API paths bypass stale PWA navigation caches.
      // All account data still goes through authenticated backend endpoints.
      const shell=await fetch(appOrigin(req)+"/index.html",{cache:"no-store",signal:AbortSignal.timeout(10000)});
      if(!shell.ok)throw new Error("shell_unavailable");
      const html=(await shell.text()).replace("<head>",'<head><script>history.replaceState(null,"","/");</script>');
      res.statusCode=200;res.setHeader("Content-Type","text/html; charset=utf-8");res.setHeader("Cache-Control","no-store, max-age=0");return res.end(html);
    }catch{return send(res,503,{ok:false,error:"shell_unavailable"});}
  }
  if(["form","form-login","owner-link"].includes(action))return nativeLogin(req,res,handler);
  if(["login","logout","session","recover","password"].includes(action)&&req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});

  const body=req.body&&typeof req.body==="object"?req.body:{};
  if(action==="login"&&isNeonAdminEmail(body.email)){
    try{
      const result=await neonLogin(String(body.email||""),String(body.password||""));
      if(!result.ok)return send(res,result.status||503,{ok:false,error:result.error||"neon_auth_unavailable"});
      res.setHeader("Set-Cookie",result.cookies);
      return send(res,200,{ok:true,session:result.session,user_id:result.access.user_id,email:result.access.email,role:result.access.role,workspace_id:result.access.workspace_id,expires_at:result.access.expires_at});
    }catch{return send(res,503,{ok:false,error:"neon_auth_unavailable"});}
  }
  if(action==="session"&&hasNeonSessionCookie(req)){
    try{
      const result=await neonSession(req);
      if(!result.ok)return send(res,result.status||401,{ok:false,error:result.error||"invalid_session"});
      res.setHeader("Set-Cookie",result.cookies);
      return send(res,200,result.access);
    }catch{return send(res,503,{ok:false,error:"neon_auth_unavailable"});}
  }
  if(action==="logout"&&hasNeonSessionCookie(req)){
    try{
      const result=await neonLogout(req);
      res.setHeader("Set-Cookie",result.cookies);
      return send(res,result.status||200,{ok:true});
    }catch{return send(res,503,{ok:false,error:"neon_auth_unavailable"});}
  }
  if(action==="recover"&&isNeonAdminEmail(body.email)){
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
      const result=await neonRequestPasswordReset(String(body.email),redirectTo);
      return send(res,result.ok?200:(result.status||503),{ok:!!result.ok,error:result.error||null});
    }catch{return send(res,503,{ok:false,error:"recovery_unavailable"});}
  }
  if(action==="password"&&typeof body.token==="string"&&body.token&&typeof body.password==="string"){
    try{
      const result=await neonResetPassword(body.password,body.token);
      return send(res,result.ok?200:(result.status||400),{ok:!!result.ok,error:result.error||null});
    }catch{return send(res,503,{ok:false,error:"reset_failed"});}
  }
  if(!["health","login","logout","session","recover","password"].includes(action))return send(res,404,{ok:false,error:"not_found"});
  if(action==="health"&&req.method!=="GET")return send(res,405,{ok:false,error:"method_not_allowed"});
  if(action!=="health"&&req.method!=="POST")return send(res,405,{ok:false,error:"method_not_allowed"});

  let config;
  try{config=supabaseConfig()}catch{return send(res,503,{ok:false,error:"auth_configuration_missing_or_invalid"})}
  const headers={
    apikey:config.key,
    "Content-Type":"application/json"
  };
  const authorization=String(req.headers.authorization||"").trim();
  if(authorization)headers.Authorization=authorization;
  const localSession=String(req.headers["x-cloudent-x-session"]||"").trim();
  if(localSession)headers["x-cloudent-x-session"]=localSession;

  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),12000);
  try{
    const upstream=await fetch(config.url+"/functions/v1/cloudent-x-local-auth"+"?action="+encodeURIComponent(action),{
      method:req.method,
      headers,
      body:req.method==="POST"?JSON.stringify(req.body||{}):undefined,
      signal:controller.signal
    });
    const text=await upstream.text();
    let payload=null;
    try{payload=text?JSON.parse(text):{}}catch{payload={ok:false,error:"invalid_upstream_response"};}
    if(upstream.ok){
      const access=action==="login"?payload?.session?.access_token:action==="session"?authorization.replace(/^Bearer\s+/i,""):null;
      if(access)res.setHeader("Set-Cookie","cf_access="+access+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600");
      if(action==="logout")res.setHeader("Set-Cookie","cf_access=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
    }
    return send(res,upstream.status,payload);
  }catch(error){
    console.error("auth-recovery-proxy",error?.name==="AbortError"?"upstream_timeout":"upstream_network_error");
    return send(res,503,{ok:false,error:"auth_recovery_unreachable"});
  }finally{
    clearTimeout(timeout);
  }
}
