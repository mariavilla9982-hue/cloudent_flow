import { createHmac, timingSafeEqual } from "node:crypto";
import { supabaseConfig } from "./supabase-config.js";

export const OWNER_ID="8ab89cf8-699e-4ae8-833f-1f215f1d4d69";
const OPTIONS="; Path=/; HttpOnly; Secure; SameSite=Lax";
export const clearOwnerCookies=[
  "cf_access="+OPTIONS+"; Max-Age=0",
  "cf_owner_refresh="+OPTIONS+"; Max-Age=0"
];
export const clearOwnerDeviceCookie="cf_owner_device="+OPTIONS+"; Max-Age=0";
export const isOwner=access=>access?.ok===true&&access.role==="admin"&&(access.user_id||access.session?.user?.id)===OWNER_ID;

function secret(){
  const value=String(process.env.CF_OWNER_SESSION_SECRET||"").trim();
  if(value.length<32)throw new Error("owner_session_secret_missing");
  return value;
}
function encode(value){return Buffer.from(JSON.stringify(value)).toString("base64url");}
function decode(value){
  try{return JSON.parse(Buffer.from(value,"base64url").toString("utf8"));}
  catch{return null;}
}
function sign(payload){
  const head=encode({alg:"HS256",typ:"JWT"});
  const body=encode(payload);
  const input=head+"."+body;
  const signature=createHmac("sha256",secret()).update(input).digest("base64url");
  return input+"."+signature;
}
function validSignature(token){
  const parts=String(token||"").split(".");
  if(parts.length!==3)return false;
  let actual;
  try{actual=Buffer.from(parts[2],"base64url");}catch{return false;}
  const expected=createHmac("sha256",secret()).update(parts[0]+"."+parts[1]).digest();
  return actual.length===expected.length&&timingSafeEqual(actual,expected);
}
function readToken(token){
  const parts=String(token||"").split(".");
  if(parts.length!==3)return null;
  return decode(parts[1]);
}
export function createOwnerAccessToken(authIssuer){
  const now=Math.floor(Date.now()/1000);
  return sign({
    iss:authIssuer,sub:OWNER_ID,aud:"authenticated",role:"authenticated",
    iat:now,exp:now+12*60*60,cf_owner_session:true
  });
}
export function verifyOwnerAccessToken(token,authIssuer){
  const claims=readToken(token);
  if(!claims?.cf_owner_session)return null;
  if(!validSignature(token))return false;
  const now=Math.floor(Date.now()/1000);
  if(claims.iss!==authIssuer||claims.sub!==OWNER_ID||claims.aud!=="authenticated"||!Number.isFinite(Number(claims.exp))||Number(claims.exp)<=now)return false;
  return claims;
}
export function createOwnerDeviceCookie(){
  const now=Math.floor(Date.now()/1000);
  const value=sign({sub:OWNER_ID,purpose:"cloudent_owner_device",iat:now,exp:now+30*24*60*60});
  return "cf_owner_device="+encodeURIComponent(value)+OPTIONS+"; Max-Age=2592000";
}
function cookie(req,name){
  const raw=String(req.headers.cookie||"").split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="))?.slice(name.length+1)||"";
  try{return raw.length<=20000?decodeURIComponent(raw):"";}catch{return "";}
}
export function verifyOwnerDeviceCookie(value){
  const claims=readToken(value);
  if(!claims||claims.purpose!=="cloudent_owner_device"||claims.sub!==OWNER_ID||!validSignature(value))return false;
  return Number.isFinite(Number(claims.exp))&&Number(claims.exp)>Math.floor(Date.now()/1000);
}
export function ownerCookies(session){
  return [
    "cf_access="+encodeURIComponent(session.access_token)+OPTIONS+"; Max-Age=3600",
    "cf_owner_refresh="+encodeURIComponent(session.refresh_token)+OPTIONS+"; Max-Age=2592000"
  ];
}
export async function verifySession(token,authRecovery){
  let status=503,access=null;
  try{await authRecovery({method:"POST",url:"/api/auth-recovery?action=session",headers:{authorization:"Bearer "+token},body:{}},{statusCode:503,setHeader(){},end(raw){status=this.statusCode;try{access=JSON.parse(raw)}catch{}}});}catch{}
  return {status,access};
}
export async function restoreOwner(req,authRecovery){
  const device=cookie(req,"cf_owner_device");
  if(device){
    if(!verifyOwnerDeviceCookie(device))return {invalid:true};
    try{
      const cfg=supabaseConfig();
      const accessToken=createOwnerAccessToken(cfg.url+"/auth/v1");
      const proof=await verifySession(accessToken,authRecovery);
      if(proof.status!==200)return [401,403].includes(proof.status)?{invalid:true}:{unavailable:true};
      if(!isOwner(proof.access))return {invalid:true};
      return {
        access:proof.access,
        session:{
          access_token:accessToken,
          expires_at:Math.floor(Date.now()/1000)+12*60*60,
          user:{id:OWNER_ID,email:proof.access.email||""}
        }
      };
    }catch{return {unavailable:true};}
  }

  const token=cookie(req,"cf_access"),refresh=cookie(req,"cf_owner_refresh");
  if(!token&&!refresh)return null;
  if(token){
    const proof=await verifySession(token,authRecovery);
    if(proof.status===200){
      if(!isOwner(proof.access))return null;
      const expiry=Date.parse(proof.access.expires_at||"");
      if(!refresh&&!(expiry>Date.now()+60000))return null;
      if(!refresh||expiry>Date.now()+60000)return {access:proof.access,session:{access_token:token,expires_at:expiry/1000,user:{id:proof.access.user_id,email:proof.access.email}}};
    }else if(proof.status!==401){
      return proof.status===403?{invalid:true}:{unavailable:true};
    }
  }
  if(!refresh)return null;
  try{
    const cfg=supabaseConfig();
    const response=await fetch(cfg.url+"/auth/v1/token?grant_type=refresh_token",{method:"POST",headers:{apikey:cfg.key,"Content-Type":"application/json"},body:JSON.stringify({refresh_token:refresh}),signal:AbortSignal.timeout(10000)});
    const session=await response.json();
    if(!response.ok)return [400,401,403].includes(response.status)?{invalid:true}:{unavailable:true};
    if(!session?.access_token||!session.refresh_token)return {unavailable:true};
    if(session.user?.id!==OWNER_ID)return {invalid:true};
    const proof=await verifySession(session.access_token,authRecovery);
    if(proof.status!==200)return [401,403].includes(proof.status)?{invalid:true}:{unavailable:true,cookie:ownerCookies(session)};
    if(!isOwner(proof.access))return {invalid:true};
    return {session,access:proof.access,cookie:ownerCookies(session)};
  }catch{return {unavailable:true};}
}
