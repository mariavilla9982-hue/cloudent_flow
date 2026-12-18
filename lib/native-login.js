import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { sameAppOrigin } from "./app-origins.js";
import { clearOwnerCookies,clearOwnerDeviceCookie,createOwnerAccessToken,createOwnerDeviceCookie,isOwner,ownerCookies,restoreOwner,verifySession,OWNER_ID } from "./owner-session.js";
import { supabaseConfig } from "./supabase-config.js";

const escape=value=>String(value||"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const safeJSON=value=>JSON.stringify(value).replace(/</g,"\\u003c").replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029");


function ownerDeviceHTML(nonce){
  return '<h1>Ativar acesso neste dispositivo</h1><p id="message">Validando seu acesso privado…</p><script nonce="'+nonce+'">(()=>{const token=location.hash.slice(1);history.replaceState(null,"",location.pathname+location.search);if(!/^[A-Za-z0-9_-]{50,100}$/.test(token)){document.getElementById("message").textContent="Link de ativação inválido ou incompleto.";return;}const form=document.createElement("form");form.method="POST";form.action="/api/auth-recovery?action=owner-device";const input=document.createElement("input");input.type="hidden";input.name="bootstrap_token";input.value=token;form.appendChild(input);document.body.appendChild(form);form.submit();})();</script><noscript>Ative JavaScript para ativar o acesso.</noscript>';
}

function page(res,status,{message="",email="",session=null,cookie=null,access=null,loginEvent=true,privateEntry=false,bootstrapEntry=false}={}){
  const nonce=randomBytes(18).toString("base64");
  res.statusCode=status;
  res.setHeader("Content-Type","text/html; charset=utf-8");
  res.setHeader("Cache-Control","no-store, max-age=0");
  // Preserve Origin on same-origin form submissions while suppressing cross-origin referrers.
  res.setHeader("Referrer-Policy","same-origin");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Content-Security-Policy",`default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
  if(cookie)res.setHeader("Set-Cookie",cookie);
  const content=bootstrapEntry?ownerDeviceHTML(nonce):privateEntry
    ?`<h1>Acesso privado</h1><p id="message">Preparando sua entrada…</p><script nonce="${nonce}">(()=>{const token=location.hash.slice(1);history.replaceState(null,"",location.pathname+location.search);if(!/^[a-f0-9]{40,128}$/i.test(token)){document.getElementById("message").textContent="Abra o link privado completo que você recebeu.";return;}const form=document.createElement("form");form.method="POST";form.action="/api/auth-recovery?action=owner-link";const input=document.createElement("input");input.type="hidden";input.name="token_hash";input.value=token;form.appendChild(input);document.body.appendChild(form);form.submit();})();</script><noscript>Ative JavaScript para usar seu link privado.</noscript>`
    :session
    ?`<h1>Acesso confirmado</h1><p id="message">Abrindo seu workspace…</p><script nonce="${nonce}">try{const next=${safeJSON(session)};let old=null;try{old=JSON.parse(localStorage.getItem("cloudentflow-user-session")||"null");}catch{}localStorage.setItem("cloudentflow-user-session",JSON.stringify(old?.access_token===next.access_token&&!next.refresh_token?{...old,...next}:next));const proof=${safeJSON(access)};sessionStorage.setItem("cloudentflow-native-login",JSON.stringify({...proof,session:{...(proof?.session||{}),access_token:next.access_token},issued_at:Date.now()}));${loginEvent?'localStorage.setItem("cloudentflow-login-audit-pending","1");':''}location.replace("/api/auth-recovery?action=app");}catch{document.getElementById("message").textContent="O navegador bloqueou o armazenamento da sessão. Permita dados deste site para continuar.";}</script><noscript>Ative JavaScript para abrir o workspace.</noscript>`
    :`<h1>Entrar no CloudentFlow</h1><p>Use a conta vinculada ao seu workspace.</p><p role="alert">${escape(message)}</p><form method="post" action="/api/auth-recovery?action=form-login"><label>Email<input name="email" type="email" autocomplete="username" required maxlength="320" value="${escape(email)}"></label><label>Senha<input name="password" type="password" autocomplete="current-password" required maxlength="4096"></label><button type="submit">Entrar</button></form><p><a href="/recuperar-acesso.html">Recuperar acesso / definir senha</a></p>`;
  res.end(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acesso · CloudentFlow</title><style nonce="${nonce}">*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080808;color:#eee;font:16px system-ui}main{width:min(400px,90vw);padding:28px;border:1px solid #303030;border-radius:16px}h1{font-size:24px}p{line-height:1.5;color:#bbb}form,label{display:grid;gap:10px}form{gap:20px}input,button{width:100%;padding:13px;border:1px solid #444;border-radius:8px;font:inherit}input{background:#171717;color:#fff}button{background:#fff;color:#080808;cursor:pointer}a{color:#ddd}[role=alert]{color:#ffaaaa}</style></head><body><main>${content}</main></body></html>`);
}

export default async function handler(req,res,authRecovery){
  const mode=new URL(req.url||"/","https://cloudent.invalid").searchParams.get("action");
  if(req.method==="GET"){
    if(mode==="owner-device")return page(res,200,{bootstrapEntry:true});
    if(mode==="owner-link")return page(res,200,{privateEntry:true});
    if(new URL(req.url||"/","https://cloudent.invalid").searchParams.get("forget")==="1")return page(res,200,{cookie:[...clearOwnerCookies,clearOwnerDeviceCookie]});
    const restored=await restoreOwner(req,authRecovery);
    if(restored?.session)return page(res,200,{...restored,loginEvent:false,access:{ok:true,session:{access_token:restored.session.access_token},role:restored.access.role,workspace_id:restored.access.workspace_id}});
    if(restored?.invalid)return page(res,200,{cookie:[...clearOwnerCookies,clearOwnerDeviceCookie]});
    if(restored?.unavailable)return page(res,503,{cookie:restored.cookie,message:"Não foi possível verificar seu acesso salvo. Tente novamente em instantes."});
    return page(res,200);
  }
  if(req.method!=="POST"){res.setHeader("Allow","GET, POST");return page(res,405,{message:"Método não permitido."});}
  if(!sameAppOrigin(req))return page(res,403,{message:"Abra o acesso pelo endereço oficial do CloudentFlow."});
  let body=req.body;
  if(typeof body==="string"){
    if(body.length>20000)return page(res,413,{message:"Dados de acesso inválidos."});
    body=Object.fromEntries(new URLSearchParams(body));
  }
  if(mode==="owner-device"){
    const provided=typeof body?.bootstrap_token==="string"?body.bootstrap_token:"";
    const expected=String(process.env.CF_OWNER_BOOTSTRAP_HASH||"").trim().toLowerCase();
    const digest=createHash("sha256").update(provided).digest("hex");
    if(!provided||!/^[a-f0-9]{64}$/.test(expected)||!timingSafeEqual(Buffer.from(digest),Buffer.from(expected))){
      return page(res,403,{message:"Link de ativação inválido ou já utilizado."});
    }
    try{
      const cfg=supabaseConfig();
      const accessToken=createOwnerAccessToken(cfg.url+"/auth/v1");
      const proof=await verifySession(accessToken,authRecovery);
      if(proof.status!==200||!isOwner(proof.access))return page(res,403,{message:"O acesso administrativo não pôde ser confirmado no Neon."});
      const databaseUrl=String(process.env.NEON_DATABASE_URL||"").trim();
      if(!databaseUrl)throw new Error("neon_database_not_configured");
      const sql=neon(databaseUrl);
      const claimKey="cloudent_owner_device_claim_"+digest.slice(0,24);
      const claim=await sql.query(
        "INSERT INTO public.app_settings(id,key,value,updated_at) VALUES(gen_random_uuid(),$1,$2::jsonb,now()) ON CONFLICT(key) DO NOTHING RETURNING key",
        [claimKey,JSON.stringify({user_id:OWNER_ID,claimed_at:new Date().toISOString()})]
      );
      const rows=Array.isArray(claim)?claim:(claim?.rows||[]);
      if(!rows.length)return page(res,409,{message:"Este link já foi utilizado. Atualize a página do CloudentFlow."});
      const expiresAt=Math.floor(Date.now()/1000)+12*60*60;
      const session={access_token:accessToken,token_type:"bearer",expires_in:12*60*60,expires_at:expiresAt,refresh_token:"",user:{id:OWNER_ID,email:proof.access.email||""}};
      return page(res,200,{
        session,
        cookie:[createOwnerDeviceCookie(),...clearOwnerCookies],
        access:{ok:true,user_id:OWNER_ID,role:"admin",workspace_id:proof.access.workspace_id},
        loginEvent:false
      });
    }catch(error){
      return page(res,503,{message:"Não foi possível ativar o dispositivo. O serviço de sessão não respondeu."});
    }
  }
  if(mode==="owner-link"){
    const hash=typeof body?.token_hash==="string"?body.token_hash:"";
    if(!/^[a-f0-9]{40,128}$/i.test(hash))return page(res,401,{message:"Link privado inválido ou incompleto."});
    try{
      const cfg=supabaseConfig();
      const response=await fetch(cfg.url+"/auth/v1/verify",{method:"POST",headers:{apikey:cfg.key,"Content-Type":"application/json"},body:JSON.stringify({token_hash:hash,type:"email"}),signal:AbortSignal.timeout(10000)});
      const session=await response.json();
      if(!response.ok)return page(res,response.status===429?429:response.status>=500?503:401,{message:response.status===429?"Muitas tentativas. Aguarde alguns minutos.":response.status>=500?"O serviço de acesso está indisponível.":"Link privado expirado, utilizado ou inválido."});
      if(!session?.access_token||!session.refresh_token||session.user?.id!==OWNER_ID||session.user?.factors?.some(f=>f.status==="verified"))return page(res,403,{message:"Este link não autoriza a entrada nesta conta."});
      const proof=await verifySession(session.access_token,authRecovery);
      if(proof.status!==200||!isOwner(proof.access))return page(res,[401,403].includes(proof.status)||proof.status===200?403:503,{message:"Não foi possível confirmar seu acesso administrativo."});
      return completeNativeLogin(res,{ok:true,session,role:proof.access.role,workspace_id:proof.access.workspace_id});
    }catch{return page(res,503,{message:"Não foi possível concluir o acesso privado."});}
  }
  const email=typeof body?.email==="string"?body.email.trim():"";
  const password=typeof body?.password==="string"?body.password:"";
  if(!email||!password||email.length>320||password.length>4096)return page(res,400,{message:"Informe email e senha válidos.",email:email.slice(0,320)});
  let payload=null,status=503;
  const headers={};
  try{
    // Same verifier and membership checks as the SPA, without browser fetch.
    await authRecovery({method:"POST",url:"/api/auth-recovery?action=login",headers:{},body:{email,password}},{
      statusCode:503,
      setHeader(name,value){headers[name.toLowerCase()]=value;},
      end(raw){status=this.statusCode;try{payload=JSON.parse(raw)}catch{payload=null;}}
    });
  }catch{/* Do not log credentials, tokens or upstream bodies. */}
  if(status===200&&payload?.ok===true&&payload.session?.access_token&&["admin","x_user"].includes(payload.role)&&payload.workspace_id){
    return completeNativeLogin(res,payload,headers["set-cookie"]);
  }
  const message=status===401?"Email ou senha incorretos.":status===403?"Sua conta não tem acesso ativo ao workspace.":status===429?"Muitas tentativas. Aguarde alguns minutos.":"O servidor de acesso não respondeu. Tente novamente em instantes.";
  return page(res,[401,403,429].includes(status)?status:503,{message,email});
}

function completeNativeLogin(res,payload,existingCookie=null){
  const remembered=isOwner(payload)&&payload.session.refresh_token;
  const cookie=remembered?[...ownerCookies(payload.session),clearOwnerDeviceCookie]:[existingCookie,clearOwnerCookies[1],clearOwnerDeviceCookie].filter(Boolean);
  return page(res,200,{session:payload.session,cookie,access:{ok:true,session:{access_token:payload.session.access_token},role:payload.role,workspace_id:payload.workspace_id}});
}
