import assert from 'node:assert/strict';
import process from 'node:process';
process.env.NEON_AUTH_BASE_URL='https://neon.test/auth';
process.env.CF_NEON_ADMIN_AUTH_USER_ID='neon-owner-user';
process.env.CF_NEON_ADMIN_LEGACY_USER_ID='8ab89cf8-699e-4ae8-833f-1f215f1d4d69';
process.env.CF_NEON_ADMIN_WORKSPACE_ID='workspace';
process.env.CF_NEON_APP_ORIGIN='https://cloudent-flow.vercel.app';
const {default:handler}=await import('../api/auth-recovery.js');
const {OWNER_ID}=await import('../lib/owner-session.js');
let userId='neon-owner-user',unavailable=false,expired=false,calls=0;
global.fetch=async(url,options)=>{
  calls++;
  assert.equal(url,'https://neon.test/auth/get-session');
  assert(String(options.headers.Cookie||'').includes('session_token='));
  if(unavailable)return Response.json({error:'unavailable'},{status:503});
  if(expired)return Response.json({error:'expired'},{status:401});
  return Response.json({user:{id:userId,email:'test@example.invalid'},session:{expiresAt:new Date(Date.now()+3600000).toISOString()}},{headers:{'set-auth-jwt':'fresh-access'}});
};
async function request(cookie='',method='GET',url='/api/auth-recovery?action=form'){
  const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},end(s){this.body=s}};
  const fullCookie=cookie?('session_token=valid; '+cookie):'';
  await handler({url,method,headers:{cookie:fullCookie,origin:'https://cloudent-flow.vercel.app',host:'cloudent-flow.vercel.app'},body:{email:'test@example.invalid',password:'test'}},res);
  return res;
}
let r=await request();assert.equal(calls,0);assert(r.body.includes('<form'));
r=await request('cf_access=good');assert.equal(r.statusCode,200);assert(r.body.includes('Acesso confirmado'));assert(!r.body.includes('<form'));assert(!r.body.includes('cloudentflow-login-audit-pending'));assert.equal(OWNER_ID,'8ab89cf8-699e-4ae8-833f-1f215f1d4d69');
userId='another-user';r=await request('cf_access=good');assert(r.body.includes('<form'),'non-owner account keeps normal login');assert(r.headers['set-cookie'].every(x=>x.includes('Max-Age=0')));
userId='neon-owner-user';unavailable=true;calls=0;r=await request('cf_access=good');assert.equal(r.statusCode,503);assert(!r.body.includes('Acesso confirmado'));assert.equal(calls,1);unavailable=false;
expired=true;r=await request('cf_access=good');assert.equal(r.statusCode,200);assert(r.body.includes('<form'));assert(r.headers['set-cookie'].every(x=>x.includes('Max-Age=0')));expired=false;
calls=0;r=await request('cf_access=good','GET','/api/auth-recovery?action=form&forget=1');assert.equal(calls,0);assert(r.body.includes('<form'));assert(r.headers['set-cookie'].every(x=>x.includes('Max-Age=0')));
console.log('PASS Neon owner session: exact owner auto-entry, other accounts stay at login, unavailable auth preserves access state, invalid session closes and forget=1 clears cookies');