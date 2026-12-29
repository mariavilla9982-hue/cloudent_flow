import assert from 'node:assert/strict';
import handler from '../api/auth-recovery.js';
import {base,endpoint} from '../lib/sb-session.js';
const user_id='8ab89cf8-699e-4ae8-833f-1f215f1d4d69';
const origin='https://cloudent-neon.vercel.app';
const token='test.'+Buffer.from(JSON.stringify({sub:user_id,iss:base+'/auth/v1',exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.test';
let allowed=true;
globalThis.fetch=async(url,opts)=>{
 if(url.startsWith(base+'/auth/v1/token?'))return Response.json({access_token:token,refresh_token:'test-refresh'});
 if(url===endpoint+'?action=membership'&&allowed&&opts.headers.Authorization==='Bearer '+token)return Response.json({ok:true,user_id,role:'admin',workspace_id:'workspace'});
 if(url.startsWith(endpoint+'?action=core&')&&opts.headers.Authorization==='Bearer '+token)return Response.json({ok:true});
 return Response.json({}, {status:401});
};
async function call(action,cookie='',method='POST'){
 const r={headers:{},setHeader(k,v){this.headers[k]=v},end(data){this.data=String(data)}};
 await handler({headers:{host:new URL(origin).host,origin,cookie},method,url:'/api/auth-recovery?action='+action,body:{email:'test@example.org',password:'test'}},r);
 return r;
}
const signed=await call('form-login');
assert.equal(signed.statusCode,200);
const cookies=signed.headers['Set-Cookie'];
assert(cookies.every(v=>v.includes('HttpOnly')&&v.includes('Secure')));
assert(!signed.data.includes('test-refresh'));
const c=cookies.map(v=>v.split(';')[0]).join('; ');
assert.equal((await call('session',c)).statusCode,200);
assert.equal((await call('session','cf_sb_refresh=test-refresh')).statusCode,200);
assert.equal((await call('core&resource=production',c,'GET')).statusCode,200);
assert.equal((await call('core&resource=production','','GET')).statusCode,401);
assert.equal((await call('core&internal=video',c)).statusCode,403);
assert.equal((await call('logout',c)).statusCode,200);
allowed=false;
assert.equal((await call('session',c)).statusCode,401);
console.log('Supabase session mock OK');
