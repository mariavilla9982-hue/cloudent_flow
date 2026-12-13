import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const origin='https://cloudent-flow.vercel.app';
const base='https://neon.test/auth';
process.env.NEON_AUTH_BASE_URL=base;
process.env.CF_NEON_ADMIN_AUTH_USER_ID='neon-admin-user';
process.env.CF_NEON_ADMIN_LEGACY_USER_ID='owner';
process.env.CF_NEON_ADMIN_WORKSPACE_ID='workspace';
process.env.CF_NEON_APP_ORIGIN=origin;
const {default:handler}=await import('../api/auth-recovery.js');
let calls=0,outcome=200,sessionStatus=200,sessionUserId='neon-admin-user',bodySeen;
globalThis.fetch=async(url,options)=>{
  calls++;
  if(url===base+'/sign-in/email'){
    assert.equal(options.method,'POST');
    bodySeen=JSON.parse(options.body);
    const headers=outcome===200?{'set-cookie':'session_token=neon-session; Path=/; HttpOnly; Secure; SameSite=Lax'}:{};
    return Response.json({}, {status:outcome,headers});
  }
  if(url===base+'/get-session'){
    assert(String(options.headers.Cookie||'').includes('session_token=neon-session'));
    return Response.json({user:{id:sessionUserId,email:'person@example.com'},session:{expiresAt:new Date(Date.now()+3600000).toISOString()}},{status:sessionStatus,headers:{'set-auth-jwt':'test-token'}});
  }
  if(url===origin+'/index.html')return new Response('<html><head></head><body>public shell</body></html>');
  throw new Error('unexpected auth URL '+url);
};
async function run(method='GET',body={},requestOrigin=origin,host='cloudent-flow.vercel.app'){
  const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},end(s){this.body=s}};
  await handler({method,url:'/api/auth-recovery?action=form',headers:{origin:requestOrigin,host},body},res);
  return res;
}
let r=await run();
assert.equal(r.statusCode,200);
assert.match(r.body,/<form method="post" action="\/api\/auth-recovery\?action=form-login">/);
assert(!r.body.includes('fetch('));assert(!r.body.includes('src='));assert.equal(calls,0);
assert.equal(r.headers['cache-control'],'no-store, max-age=0');
assert.equal(r.headers['referrer-policy'],'same-origin');
assert(r.headers['content-security-policy'].includes("frame-ancestors 'none'"));
r=await run('POST',{email:'person@example.com',password:'test'},'https://foreign.example');
assert.equal(r.statusCode,403);assert.equal(calls,0);
assert.equal(r.headers['referrer-policy'],'same-origin');
r=await run('POST',{email:'person@example.com',password:'test'},'null');
assert.equal(r.statusCode,403);assert.equal(calls,0);
r=await run('POST',{});
assert.equal(r.statusCode,400);assert.equal(calls,0);
for(const status of [401,403,429,503]){
  outcome=status;r=await run('POST',{email:'person@example.com',password:'test'});
  assert.equal(r.statusCode,status);
  assert(!r.headers['set-cookie']);
  assert(!r.body.includes('test-token'));
}
outcome=200;sessionStatus=200;sessionUserId='neon-admin-user';calls=0;
r=await run('POST','email=person%40example.com&password=test');
assert.equal(r.statusCode,200);
assert.deepEqual(bodySeen,{email:'person@example.com',password:'test'});
assert(String(r.headers['set-cookie']).includes('HttpOnly; Secure; SameSite=Lax'));
const stored=new Map();let target;
const script=r.body.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
new vm.Script(script).runInNewContext({localStorage:{setItem:(k,v)=>stored.set(k,v)},sessionStorage:{setItem:(k,v)=>stored.set(k,v)},location:{replace:v=>target=v},document:{getElementById:()=>({})}});
assert.equal(target,'/api/auth-recovery?action=app');
assert.equal(JSON.parse(stored.get('cloudentflow-native-login')).session.access_token,'test-token');
assert.equal(JSON.parse(stored.get('cloudentflow-user-session')).access_token,'test-token');
assert.equal(stored.get('cloudentflow-login-audit-pending'),'1');
r=await run('POST',{email:'person@example.com',password:'test'},'https://cloudentflow-pc.vercel.app','cloudentflow-pc.vercel.app');
assert.equal(r.statusCode,200);assert(r.headers['set-cookie']);
r=await run('POST',{email:'person@example.com',password:'test'},origin,'cloudentflow-pc.vercel.app');
assert.equal(r.statusCode,403);
sessionUserId='not-admin';r=await run('POST',{email:'person@example.com',password:'test'});
assert.equal(r.statusCode,403);assert(!r.headers['set-cookie']);assert(!r.body.includes('test-token'));
const html=fs.readFileSync('index.html','utf8');
assert.match(html,/<form class="login-card" method="post" action="\/api\/auth-recovery\?action=form-login"/);
assert.match(html,/id="loginEmail" name="email"/);
assert.match(html,/id="loginPassword" name="password"/);
sessionUserId='neon-admin-user';
globalThis.fetch=async url=>{assert.equal(url,origin+'/index.html');return new Response('<html><head></head><body>public shell</body></html>')};
const shell={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},end(s){this.body=s}};
await handler({method:'GET',url:'/api/auth-recovery?action=app',headers:{host:'cloudent-flow.vercel.app'}},shell);
assert.equal(shell.statusCode,303);assert.equal(shell.headers.location,origin+'/');
globalThis.fetch=async url=>{assert.equal(url,'https://cloudentflow-pc.vercel.app/index.html');return new Response('<html><head></head><body>public shell</body></html>')};
await handler({method:'GET',url:'/api/auth-recovery?action=app',headers:{host:'cloudentflow-pc.vercel.app'}},shell);
assert.equal(shell.statusCode,303);assert.equal(shell.headers.location,'https://cloudentflow-pc.vercel.app/');
console.log('PASS Neon native login, same-origin guard, credential/role/rate/upstream errors, session cookies, safe session transfer and public shell routing');