import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHmac,timingSafeEqual,randomBytes,randomUUID,createCipheriv} from 'node:crypto';
import * as identity from '../lib/neon-instagram-accounts.js';
const src=fs.readFileSync(new URL('../api/auth-recovery.js',import.meta.url),'utf8');
const block=src.slice(src.indexOf('const META_GRAPH_VERSION'),src.indexOf('async function handleCredentials'));
const UID='8ab89cf8-699e-4ae8-833f-1f215f1d4d69', WS='639e81a6-7a05-42a2-817e-ddfe15341fe3';
const origin='https://cloudent-neon.vercel.app', headers={origin,host:'cloudent-neon.vercel.app'};
const key=Buffer.alloc(32,1); let existing=false,role='admin',assigned=[],profiles={},writes=[];
const db=async (pieces,...values)=>{const q=pieces.join('?'); if(q.includes('select id from public.platform_accounts where platform='))return existing?[{id:'old'}]:[];if(q.includes('insert into public.platform_accounts')){writes.push({table:'account',values});return [{id:values[0]}]};if(q.includes('select enabled,external_account_id from public.integrations'))return [{enabled:false}];if(q.includes('insert into public.integrations')){writes.push({table:'integration',values});return []}throw Error('Unexpected db SQL '+q)};
const vault=async(pieces,...values)=>{const q=pieces.join('?');if(q.includes('select ciphertext'))return [{ciphertext:'x'}];if(q.includes('insert into cloudent_private.api_credentials')){writes.push({table:'vault',values});return []}throw Error('Unexpected vault SQL '+q)};
const fakeFetch=async url=>{const u=new URL(url);const path=u.pathname;const result=path.endsWith('oauth/access_token')?{access_token:'mock-only-access-token',expires_in:3600}:path.endsWith('/me')?{id:'99999',client_business_id:'88888'}:path.endsWith('assigned_instagram_accounts')?{data:assigned}:profiles[path.split('/').pop()];return {ok:!!result,status:result?200:400,json:async()=>result||{}}};
const fn=new Function('deps',`const {env,identity,headers,origin,key,vault,db,fakeFetch,roleFn,createHmac,timingSafeEqual,randomBytes,randomUUID,createCipheriv}=deps;
const {instagramAccountIdValid,instagramIdValid,instagramUsername,instagramUsernameValid,instagramCredentialKey,chooseInstagramAsset}=identity;
const process={env}; const fetch=fakeFetch;
const credentialDb=()=>({key,sql:vault});
const openCredential=()=> "mock-config";
const sealCredential=(value,key)=>({ciphertext:"encrypted-mock",nonce:"nonce",auth_tag:"tag"});
const neon=()=>db;const appOrigin=()=>origin;const credentialSameOrigin=req=>req.headers.origin===origin;
const hasNeonSessionCookie=()=>true;const neonSession=async()=>({ok:true,access:{role:roleFn(),user_id:env.CF_NEON_ADMIN_LEGACY_USER_ID}});
const send=(res,status,body)=>{res.statusCode=status;res.end(JSON.stringify(body))};
${block}
return {handleInstagramOAuthStart,handleInstagramOAuthCallback,readInstagramOAuthState};`);
const api=fn({env:{CF_NEON_ADMIN_LEGACY_USER_ID:UID,CF_NEON_ADMIN_WORKSPACE_ID:WS,CF_NEON_APP_DATABASE_URL:'mock'},identity,headers,origin,key,vault,db,fakeFetch,roleFn:()=>role,createHmac,timingSafeEqual,randomBytes,randomUUID,createCipheriv});
const resp=()=>({statusCode:0,headers:{},setHeader(k,v){this.headers[k]=v},end(body){this.body=body}});
async function start(username='',h=headers){const res=resp();await api.handleInstagramOAuthStart({method:'POST',headers:h},res,{username});return res}
async function callback(state,code='mock-code'){const res=resp();await api.handleInstagramOAuthCallback({method:'GET',headers,url:'/api/auth-recovery?action=instagram-oauth-callback&state='+encodeURIComponent(state)+'&code='+code},res);return res}
const stateOf=r=>new URL(JSON.parse(r.body).url).searchParams.get('state');
const statusOf=r=>new URL(r.headers.Location).searchParams.get('instagram_oauth');
const reasonOf=r=>new URL(r.headers.Location).searchParams.get('reason');
let count=0;
let r=await start();assert.equal(r.statusCode,200);assert.equal(new URL(JSON.parse(r.body).url).origin,'https://www.facebook.com');assert.equal(api.readInstagramOAuthState(stateOf(r),key).mode,'new');count++;
assert.equal((await start('',{...headers,origin:'https://evil.example'})).statusCode,403);count++;
role='member';assert.equal((await start()).statusCode,403);role='admin';count++;
assert.equal((await start('bad input')).statusCode,400);count++;
assigned=[{id:'123456789',username:'new.account'}];profiles={'123456789':{id:'123456789',username:'new.account'}};
let cb=await callback(stateOf(r));assert.equal(statusOf(cb),'success');assert.equal(writes.filter(w=>w.table==='account').length,1);assert.equal(writes[0].table,'vault');assert.ok(writes[0].values[0].startsWith('meta_ig_'));assert.ok(!JSON.stringify(writes).includes('mock-only-access-token'));count++;
writes=[];existing=true;cb=await callback(stateOf(r));assert.equal(reasonOf(cb),'instagram_account_already_registered');assert.equal(writes.length,0);existing=false;count++;
assigned.push({id:'222222222',username:'other'});profiles['222222222']={id:'222222222',username:'other'};cb=await callback(stateOf(r));assert.equal(reasonOf(cb),'instagram_select_one_account');assert.equal(writes.length,0);count++;
r=await start('@new.account');cb=await callback(stateOf(r));assert.equal(statusOf(cb),'success');assert.equal(writes.filter(w=>w.table==='account').length,1);count++;
writes=[];r=await start('missing');cb=await callback(stateOf(r));assert.equal(reasonOf(cb),'instagram_account_not_shared');assert.equal(writes.length,0);count++;
r=await start();cb=await callback(stateOf(r)+'tampered');assert.equal(cb.statusCode,400);assert.equal(writes.length,0);count++;
const id='11111111-1111-4111-8111-111111111111';const row={id,external_account_id:'123456789',enabled:true,config:{username:'new.account',source:'neon-meta-unified-login',token_storage:'neon_encrypted_vault',status:'connected'}};
assert.equal(identity.instagramTarget(row).credential,'meta_ig_'+id);assert.equal(identity.instagramTarget({...row,enabled:false}),null);assert.equal(identity.instagramTarget({...row,config:{...row.config,status:'disconnected'}}),null);count+=3;
assert.equal(identity.instagramTarget({...row,config:{username:'new.account'}}),null);count++;
console.log(count+' OAuth and identity scenarios passed');


const workerSource=fs.readFileSync(new URL('../lib/neon-instagram-worker.js',import.meta.url),'utf8');
const claimBody=workerSource.slice(workerSource.indexOf('async function igWorkerClaim('),workerSource.indexOf('async function igWorkerRelease('));
const claim=new Function('loadInstagramTargets','workspaceId','IG_WORKER_GRACE_MS',claimBody+'\nreturn igWorkerClaim;')(identity.loadInstagramTargets,()=>WS,3600000);
let queries=[];
const emptyDb={query:async(q,args)=>{queries.push({q,args});return [{...row,enabled:false}]}};
assert.deepEqual(await claim(emptyDb,'mock-worker',new Date().toISOString()),[]);assert.equal(queries.length,1);
queries=[];
const connectedDb={query:async(q,args)=>{queries.push({q,args});return queries.length===1?[row]:[]}};
await claim(connectedDb,'mock-worker',new Date().toISOString());
assert.equal(queries.length,2);assert.deepEqual(queries[1].args[0],[id]);assert.ok(queries[1].q.includes('pa.enabled and pa.id=any($1::uuid[])'));assert.ok(queries[1].q.includes('s.created_at >= $4::timestamptz'));
console.log('2 worker claim scenarios passed');
