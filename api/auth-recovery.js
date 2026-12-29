import nativeLogin from "../lib/native-login.js";
import {sameAppOrigin,appOrigin} from "../lib/app-origins.js";
import {base,endpoint,headers,auth,login,logout,session,clear} from "../lib/sb-session.js";
function send(res,status,data){
 res.statusCode=status;
 res.setHeader("Cache-Control","private,no-store");
 res.setHeader("Content-Type","application/json; charset=utf-8");
 res.end(JSON.stringify(data));
}
export default async function handler(req,res){
 const url=new URL(req.url,"https://cloudent.invalid");
 const action=url.searchParams.get("action")||"";
 const body=req.body||{};
 res.setHeader("Cache-Control","private,no-store");
 try{
  if(["form","form-login","owner-link"].includes(action))return await nativeLogin(req,res,handler);
  if(action==="app"){res.statusCode=303;res.setHeader("Location","/");return res.end();}
  if(action==="health"){
   const r=await auth("settings",undefined,undefined,"GET");
   const edge=await fetch(endpoint+"?action=membership",{headers:headers(),signal:AbortSignal.timeout(9000)});
   const ok=r.ok&&edge.status===401;
   return send(res,ok?200:503,{ok,backend:"supabase",auth:r.ok,edge:edge.status===401});
  }
  if(req.method!=="GET"&&req.headers.origin&&!sameAppOrigin(req))return send(res,403,{error:"origin_not_allowed"});
  if(["login","logout","session","recover","password","otp-send-password-reset","otp-reset-password"].includes(action)&&req.method!=="POST")return send(res,405,{error:"method_not_allowed"});
  if(action==="logout"){await logout(req);res.setHeader("Set-Cookie",clear);return send(res,200,{ok:true});}
  const email=String(body.email||"").trim().toLowerCase();
  if(action==="recover"||action==="otp-send-password-reset"){
    if(!sameAppOrigin(req))return send(res,403,{error:"origin_not_allowed"});
    if(email!==String(process.env.CF_NEON_ADMIN_EMAIL||"").toLowerCase())return send(res,200,{ok:true});
    const r=await auth("recover?redirect_to="+encodeURIComponent(appOrigin(req)+"/recuperar-acesso.html"),{email});
    return send(res,r.status,{ok:r.ok});
  }
  if(action==="otp-reset-password"||action==="password"){
    if(!sameAppOrigin(req)||typeof body.password!=="string"||body.password.length<8)return send(res,400,{error:"invalid_reset_data"});
    const token=action==="password"?body.token:(await auth("verify",{email,type:"recovery",token:body.otp})).data.access_token;
    if(!token)return send(res,400,{error:"invalid_or_expired_code"});
    const r=await auth("user",{password:body.password},token,"PUT");
    return send(res,r.status,{ok:r.ok});
  }
  if(!["login","session","credentials","core","instagram-oauth-start","instagram-oauth-callback"].includes(action)&&!action.startsWith("instagram-oauth-callback?"))return send(res,404,{error:"not_found"});
  const proof=action==="login"?await login(email,String(body.password||"")):await session(req);
  if(!proof.ok)return send(res,proof.status,{ok:false,error:proof.error});
  if(proof.cookies.length)res.setHeader("Set-Cookie",proof.cookies);
  if(action==="login"||action==="session")return send(res,200,proof.access);
  if(url.searchParams.has("internal"))return send(res,403,{error:"forbidden"});
  const r=await fetch(endpoint+url.search,{method:req.method,headers:headers(proof.session.access_token),redirect:"manual",signal:AbortSignal.timeout(51000),
   body:["GET","HEAD"].includes(req.method)?undefined:typeof body==="string"?body:JSON.stringify(body)});
  res.statusCode=r.status;
  if(r.status===302&&r.headers.get("location")?.startsWith("https://cloudent-neon.vercel.app/"))res.setHeader("Location",r.headers.get("location"));
  res.setHeader("Content-Type",r.headers.get("content-type")||"application/json");
  return res.end(Buffer.from(await r.arrayBuffer()));
 }catch{return send(res,503,{ok:false,error:"supabase_unavailable"});}
}
