import {sql} from "./database.js";
import routes from "../../../lib/current-routes.js";
import {runNeonGenjutsu,tickNeonFaceSwapPhotos,tickNeonInstagramAgenda,tickNeonInstagramTrials,refreshNeonInstagramDashboard} from "../../../lib/neon-instagram-worker.js";
import {timingSafeEqual} from "node:crypto";
import {Buffer} from "node:buffer";
const owner='8ab89cf8-699e-4ae8-833f-1f215f1d4d69', workspace='639e81a6-7a05-42a2-817e-ddfe15341fe3';
const origin='https://cloudent-neon.vercel.app';
const env=Deno.env;
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const access={ok:true,status:200,cookies:[],access:{ok:true,role:'admin',user_id:owner,workspace_id:workspace}};
async function serve(path,method,body){
 const headers=new Headers({'cache-control':'no-store'});let content;
 const res={statusCode:200,setHeader(k,v){headers.set(k,v)},end(value){content=value}};
 await routes({url:path,method,body,verifiedAccess:access,headers:{host:new URL(origin).host,origin}},res);
 return new Response(content,{status:res.statusCode,headers});
}
async function checks(){
 const results={};
 for(const [resource,method] of [['storage-backend','POST'],['genjutsu-readiness','GET'],['queue','GET'],['image-pipeline-genjutsu-models','GET'],['runninghub-status','GET'],['image-pipeline-characters','GET'],['runninghub-status','GET'],['platform-accounts','GET'],['activity-status','GET'],['face-swap','GET'],['image-pipeline','GET'],['character-sheets','GET'],['instagram-status','GET'],['production','GET'],['credentials','GET']]){
  try{const r=await serve('/api/auth-recovery?action='+(resource==='credentials'?'credentials':'core&resource='+resource),method,{});
  const d=await r.json().catch(()=>({}));
  results[resource]={status:r.status,verified:d.verified,readiness:d.readiness,ok:d.ok,error:typeof d.error==='string'&&/^[a-z_]+$/.test(d.error)?d.error:undefined};}catch(e){results[resource]={error:e.name,ref:e.name==='ReferenceError'?e.message.slice(0,70):null}}
 }
 return results;
}
Deno.serve(async req=>{
 try{
  const url=new URL(req.url),mode=url.searchParams.get('internal');
  const token=req.headers.get('authorization')||'';
  if(!mode&&!token.startsWith('Bearer '))return reply({error:'unauthorized'},401);
  if(!mode){
   const user=await fetch(env.get('SUPABASE_URL')+'/auth/v1/user',{headers:{apikey:env.get('SUPABASE_ANON_KEY'),Authorization:token},redirect:'error'});
   if(!user.ok||(await user.json()).id!==owner)return reply({error:'unauthorized'},401);
  }
  const [settings]=await sql`select (select decrypted_secret from vault.decrypted_secrets where name='cf_current_cron') as secret,(select decrypted_secret from vault.decrypted_secrets where name='cf_current_master') as master,exists(select from public.app_members where user_id=${owner}::uuid and workspace_id=${workspace}::uuid and enabled and role='admin') as valid`;
  if(!settings.valid)return reply({error:'membership'},403);

  globalThis.cfEnv={CF_NEON_ADMIN_WORKSPACE_ID:workspace,CF_NEON_ADMIN_LEGACY_USER_ID:owner,CF_CREDENTIALS_ENCRYPTION_KEY:settings.master,CF_NEON_APP_DATABASE_URL:'internal',NEON_DATABASE_URL:'internal'};
  if(mode){
   const proof=Buffer.from(req.headers.get('x-cf-cron')||'');
   if(req.method!=='POST'||!settings.secret||proof.length!==64||!timingSafeEqual(proof,Buffer.from(settings.secret)))return reply({error:'unauthorized'},401);
   
   
   if(mode==='checks')return reply(await checks());
   if(mode==='video')return reply(await runNeonGenjutsu(false));
   if(mode==='photo')return reply(await tickNeonFaceSwapPhotos());
   if(mode==='agenda')return reply((await tickNeonInstagramAgenda('run')).body);
   if(mode==='trials')return reply(await tickNeonInstagramTrials());
   if(mode==='metrics')return reply(await refreshNeonInstagramDashboard());
   return reply({},404);
  }
  if(url.searchParams.get('action')==='membership')return reply(access.access);
  return await serve('/api/auth-recovery'+url.search,req.method,['GET','HEAD'].includes(req.method)?undefined:await req.json());
 }catch(e){const code=/^[A-Z0-9]{5}$/.test(e.code)?e.code:e.name;console.error('current',code);return reply({error:'current_backend_error',code},503);}
});
