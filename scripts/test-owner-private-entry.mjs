import assert from 'node:assert/strict';
import process from 'node:process';
process.env.NEON_AUTH_BASE_URL='https://neon.test/auth';
process.env.CF_NEON_ADMIN_AUTH_USER_ID='neon-owner-user';
process.env.CF_NEON_ADMIN_LEGACY_USER_ID='8ab89cf8-699e-4ae8-833f-1f215f1d4d69';
process.env.CF_NEON_ADMIN_WORKSPACE_ID='workspace';
const {default:handler}=await import('../api/auth-recovery.js');
let calls=0;
global.fetch=async()=>{calls++;throw new Error('retired private-link route must not call Auth');};
async function request(method='GET',body={},origin='https://cloudentflow-pc.vercel.app'){
 const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},end(s){this.body=s}};
 await handler({method,url:'/api/auth-recovery?action=owner-link',headers:{host:'cloudentflow-pc.vercel.app',origin},body},res);
 return res;
}
let r=await request();assert.equal(r.statusCode,410);assert(r.body.includes('link privado antigo'));assert.equal(calls,0);
r=await request('POST',{token_hash:'a'.repeat(64)},'https://foreign.example');assert.equal(r.statusCode,403);assert.equal(calls,0);
r=await request('POST',{token_hash:'a'.repeat(64)});assert.equal(r.statusCode,410);assert(!r.body.includes('a'.repeat(64)));assert.equal(calls,0);assert(!r.headers['set-cookie']);
console.log('PASS retired owner-link route is closed with 410 and does not verify or expose legacy tokens');