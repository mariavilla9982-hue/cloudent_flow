const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('dashboard-multi-account-patch.js','utf8');
const ids=['c5f2fdd6-00e8-4ca7-adb8-281aa922ad0a','baab42af-479d-4501-88d6-598be5c4e768'];
let fixed=new Date('2026-10-29T19:30:00Z');
class Clock extends Date{constructor(...args){super(...(args.length?args:[fixed]))}static now(){return fixed.getTime()}}
const account=(id,label)=>({id,account_label:label,config:{username:label},enabled:true,platform:'instagram'});
const media=(id,account,views,timestamp='2026-10-29T04:00:00Z')=>({id,platform_account_id:account,views,timestamp,media_product_type:'REELS'});
function fixture(neon=false){
 const elements={overview:{innerHTML:''},pageTitle:{textContent:''}};let requests=[],fail=false,delay=null;
 const c=vm.createContext({window:{},document:{getElementById:id=>elements[id]||null,createElement:()=>({}),head:{appendChild:()=>{}}},Date:Clock,Intl,Map,Set,console,
  cloudSession:{user:{id:'owner'}},cloudAccess:{role:'admin'},cloudLoading:false,currentPage:'overview',
  platformAccounts:[account(ids[0],'jujuhmartinss'),account(ids[1],'japinhahbr'),{...account('old','sahrylinns'),enabled:false},{...account('disabled','old'),enabled:false}],
  NEON_BACKEND:neon,IG_METRICS_URL:'https://test/metrics',IG_FOLLOWERS_STATUS_URL:'https://test/followers',
  overview:()=>{},syncDashboardLiveMetrics:async()=>{throw Error('legacy sync must not run on dashboard')},
  loadingShell:()=>'<p>Loading</p>',loadPlatformAccounts:async()=>{},
  edgeFetch:async(url,options)=>{
   const q=new URL(url),id=q.searchParams.get('account_id');requests.push({url,method:options.method});
   if(delay)await delay;
   if(fail)throw Error('offline');
   if(q.pathname==='/followers')return {ok:true,account_id:id,current:{followers_count:id===ids[0]?80000:700,last_checked_at:fixed.toISOString()}};
   if(neon){
     const empty=id===ids[0];
     return {ok:true,account_id:id,last_collected_at:fixed.toISOString(),media:empty?[]:[media('sample',id,110)],
       summary:{since:new Date(new Date(fixed.toISOString().slice(0,10)+'T03:00:00Z').getTime()-(Number(q.searchParams.get('days'))-1)*86400000).toISOString(),
         until:fixed.toISOString(),available:!empty,media_count:empty?0:1,reels:empty?0:1,views:empty?null:110,stories:null,reach:empty?null:80,
         likes:empty?null:12,coverage:{reach:empty?0:1,likes:empty?0:1}},
       refresh_status:options.method==='POST'?{throttled:empty}:null,errors:[]};
   }
   return {ok:true,account_id:id,last_collected_at:fixed.toISOString(),summary:{since:new Date(new Date(fixed.toISOString().slice(0,10)+'T03:00:00Z').getTime()-(Number(q.searchParams.get('days'))-1)*86400000).toISOString(),until:fixed.toISOString(),available:true,views:id===ids[0]?(q.searchParams.get('days')==='1'?100:130):50,reels:id===ids[0]?(q.searchParams.get('days')==='1'?90:120):48,stories:id===ids[0]?10:2},media:id===ids[0]?
    [media('j1',id,100),media('j1',id,100),media('boundary',id,30,'2026-09-30T03:00:00Z'),media('too-old',id,1000,'2026-09-30T02:59:59Z'),media('future',id,900,'2026-10-30T03:00:00Z'),media('wrong-account',ids[1],2000),{...media('feed',id,500),media_product_type:'FEED'}]:[media('s1',id,50)]};
  }
 });
 // Browser global properties and bare names resolve to the same object.
 c.window=c;vm.runInContext(source,c);
 return {c,elements,requests,setFail:v=>fail=v,setDelay:v=>delay=v,render:()=>vm.runInContext('overview()',c)};
}
(async()=>{
 const f=fixture();await f.c.refreshDashboardMultiAccount(false);
 assert.equal(f.requests.length,4,'two read-only snapshots per account, concurrent loads coalesced');
 assert(f.requests.every(r=>r.method==='GET'));
 let markup=f.elements.overview.innerHTML;
 assert(markup.includes('<strong>150</strong>'),'official account summary totals for both accounts');
 assert(markup.includes('80.700'),'current follower totals');
 assert(!markup.includes('sahrylinns'),'inactive persona not included');
 assert(markup.includes('<span>Stories</span><b>12</b>'),'real Story summary');assert(markup.includes('<span>Reels</span><b>138</b>'));
 assert(!/canvas|<path|<polyline|<table|PRÓXIMOS POSTS|PROGRAMADOS/.test(markup));
 assert.equal(f.elements.pageTitle.textContent,'Dashboard');
 await f.c.syncDashboardLiveMetrics(true);assert.equal(f.requests.length,4,'existing cadence respects cache and avoids legacy POST');
 f.c.setDashboardAnalyticsPeriod('30');await f.c.refreshDashboardMultiAccount(false);
 assert(f.elements.overview.innerHTML.includes('<strong>180</strong>'));
 f.c.setDashboardAnalyticsPeriod('1');await f.c.refreshDashboardMultiAccount(false);
 assert.equal(f.requests.length,6,'period change rereads media only, followers reused');
 assert(f.elements.overview.innerHTML.includes('<strong>150</strong>'));
 assert(f.requests.slice(4).every(r=>new URL(r.url).searchParams.get('days')==='30'),'returning to Today reuses its cache');
 f.c.setDashboardAnalyticsPeriod('invalid');assert(f.elements.overview.innerHTML.includes('<strong>150</strong>'));
 f.setFail(true);await f.c.refreshDashboardMultiAccount(true);
 assert(f.elements.overview.innerHTML.includes('<strong>150</strong>'),'offline preserves same account and period');
 assert(f.elements.overview.innerHTML.includes('último dado preservado'));
 assert(f.elements.overview.innerHTML.includes('Instagram (Meta)'));
 assert(f.elements.overview.innerHTML.includes('29/10/2026 a 29/10/2026'));
 fixed=new Date('2026-10-30T03:01:00Z');await f.c.refreshDashboardMultiAccount(true);
 assert(!f.elements.overview.innerHTML.includes('<strong>150</strong>'),'previous day cannot masquerade as today during failure');
 fixed=new Date('2026-10-29T19:30:00Z');
 f.c.cloudSession={user:{id:'other'}};f.render();await f.c.refreshDashboardMultiAccount(false);
 assert(!f.elements.overview.innerHTML.includes('80.700'),'session switch clears private cached totals');
 assert(f.elements.overview.innerHTML.includes('<strong>—</strong>'));
 f.c.cloudSession=null;f.render();assert.equal(f.elements.overview.innerHTML,'','logout clears display');
 const late=fixture();await late.c.refreshDashboardMultiAccount(false);
 let release;late.setDelay(new Promise(r=>release=r));
 const loading=late.c.refreshDashboardMultiAccount(true);
 await new Promise(r=>setImmediate(r));
 late.c.cloudSession=null;late.render();release();await loading;
 assert.equal(late.elements.overview.innerHTML,'','late response cannot revive logged-out data');
 const unavailable=fixture();unavailable.c.cloudAccess={role:'x_user'};unavailable.render();await unavailable.c.refreshDashboardMultiAccount(true);
 assert.equal(unavailable.elements.overview.innerHTML,'');assert.equal(unavailable.requests.length,4,'no requests beyond those started before role restriction');
 const extra=fixture();await extra.c.refreshDashboardMultiAccount(false);
 extra.c.platformAccounts.push(account('new-account','nova_conta'));
 await extra.c.refreshDashboardMultiAccount(true);
 assert(!extra.elements.overview.innerHTML.includes('nova_conta'),'only Jujuh and JapinhahBR are exposed');
 assert(extra.elements.overview.innerHTML.includes('<strong>150</strong>'));
 extra.c.platformAccounts[0].enabled=false;await extra.c.refreshDashboardMultiAccount(false);
 assert(extra.elements.overview.innerHTML.includes('<strong>50</strong>'),'disconnected account excluded from totals');
 const partial=fixture();await partial.c.refreshDashboardMultiAccount(false);
 partial.c.platformAccounts.push(account('unavailable','unavailable'));partial.setFail(true);
 await partial.c.refreshDashboardMultiAccount(true);
 assert(partial.elements.overview.innerHTML.includes('<strong>150</strong>'),'missing account must not blank successful totals');
 assert(partial.elements.overview.innerHTML.includes('Algumas métricas não puderam ser atualizadas'));
 const empty=fixture();empty.c.platformAccounts=[];empty.render();await empty.c.refreshDashboardMultiAccount(false);
 assert(empty.elements.overview.innerHTML.includes('Nenhuma conta Instagram'));assert(empty.elements.overview.innerHTML.includes('<strong>—</strong>'));
 const neon=fixture(true);
 await neon.c.refreshDashboardMultiAccount(false);
 assert.equal(neon.requests.length,4);
 assert(neon.requests.every(r=>r.method==='GET'));
 assert.match(neon.elements.overview.innerHTML,/Nenhum conteúdo com métricas no período/);
 assert.match(neon.elements.overview.innerHTML,/Alcance somado<\/dt><dd>80/);
 assert.match(neon.elements.overview.innerHTML,/Stories<\/span><b>—<\/b><small>Sem coleta/);
 assert(!neon.elements.overview.innerHTML.includes('Totais parciais'));
 await neon.c.refreshDashboardMultiAccount(true);
 assert.equal(neon.requests.filter(r=>r.method==='POST'&&r.url.includes('/metrics?')).length,2);
 assert.match(neon.elements.overview.innerHTML,/Uma conta teve coleta recente/);
 assert(neon.requests.filter(r=>r.url.includes('/followers?')).every(r=>r.method==='GET'));
 neon.c.setDashboardAccount(ids[1]);
 assert.match(neon.elements.overview.innerHTML,/Resumo do Instagram de JapinhahBR/);
 assert.match(neon.elements.overview.innerHTML,/<strong>110<\/strong>/);
 assert(!neon.elements.overview.innerHTML.includes('108.367'));
 assert.equal((neon.elements.overview.innerHTML.match(/class="cf-dash-account"/g)||[]).length,1);
 const beforeScoped=neon.requests.length;
 await neon.c.refreshDashboardMultiAccount(true);
 const scopedRequests=neon.requests.slice(beforeScoped);
 assert.equal(scopedRequests.length,2);
 assert(scopedRequests.every(r=>new URL(r.url).searchParams.get('account_id')===ids[1]));
 neon.c.setDashboardAnalyticsPeriod('7');
 assert.match(neon.elements.overview.innerHTML,/Resumo do Instagram de JapinhahBR/);
 assert.match(neon.elements.overview.innerHTML,/<option value="7" selected>/);
 neon.c.setDashboardAccount(ids[0]);
 assert.match(neon.elements.overview.innerHTML,/Resumo do Instagram de Jujuh/);
 assert(!neon.elements.overview.innerHTML.includes('<strong>110</strong>'));
 neon.c.platformAccounts[0].enabled=false;neon.render();
 assert.match(neon.elements.overview.innerHTML,/aria-label="Resumo do Instagram"/);
 assert(!neon.elements.overview.innerHTML.includes('jujuhmartinss'));

 new vm.Script(fs.readFileSync('sw.js','utf8'));
 const sw=fs.readFileSync('sw.js','utf8');
 assert(Number(sw.match(/cloudentflow-pwa-v(\d+)/)?.[1])>=90);assert(sw.includes('url.pathname==="/dashboard-multi-account-patch.js"'));
 const swContext=vm.createContext({self:{addEventListener:()=>{}},Response,Headers});vm.runInContext(sw,swContext);
 const legacy='<head></head><body><script>const example=1;</script><script src="/dashboard-multi-account-patch.js?v=1"></script><script src="/dashboard-multi-account-patch.js?v=6"></script></body>';
 const patched=await (await swContext.injectCalendarPatch(new Response(legacy,{headers:{'content-type':'text/html'}}))).text();
 assert.equal((patched.match(/src="\/dashboard-multi-account-patch.js\?v=10"/g)||[]).length,1);
 assert(patched.indexOf('const example=1')<patched.indexOf('dashboard-multi-account-patch.js?v=10'));
 console.log('PASS dashboard: scoped accounts, official account totals and Story breakdown, period cache, scheduled GET and explicit Neon refresh, real Stories, stale data, session/role/logout guards, late responses, empty state, PWA single loader');
})().catch(e=>{console.error(e);process.exitCode=1});
