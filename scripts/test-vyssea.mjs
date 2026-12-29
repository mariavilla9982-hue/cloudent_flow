import assert from 'node:assert/strict';
import {tickGenjutsu,genjutsuTicket} from '../lib/neon-genjutsu.js';
import {VYSSEA,validateVyssea} from '../lib/vyssea.js';
import {createManualGenjutsuPrompt} from '../supabase/functions/_shared/genjutsu-gemini.ts';
const graph=Object.fromEntries([[1,'VHS_LoadVideo','video'],[2,'LoadImage','image'],[159,'ComfySwitchNode','switch'],[217,'StringConcatenate','string_b'],[148,'SaveVideo','video'],[170,'SaveVideo','video']].map(([id,class_type,key])=>[id,{class_type,inputs:{[key]:true}}]));
validateVyssea({code:0,data:JSON.stringify(graph)});
assert.throws(()=>validateVyssea({...graph,217:{...graph[217],inputs:{string_a:'abc'}}}));
assert.throws(()=>validateVyssea({...graph,170:null}));
assert.equal((await genjutsuTicket({},'u',{duration_seconds:16})).status,400);
const task='2130000000000000000';
const job={user_id:'u',id:'j',original_storage_path:'u/v',frame_storage_path:'u/i',original_size_bytes:3,frame_size_bytes:4,original_mime_type:'video/mp4',frame_mime_type:'image/png',
meta:{workflow_id:VYSSEA,source_duration_seconds:12,genjutsu_prompt:await createManualGenjutsuPrompt('test prompt',12,'j'),
runninghub_uploaded_inputs:{created_at:new Date().toISOString(),video:{path:'u/v',size:3,type:'video/mp4',ref:'a.mp4'},image:{path:'u/i',size:4,type:'image/png',ref:'b.png'}}}};
let payload,files=[],ready=false,creates=0,puts=[];
const deps={db:{async query(sql,args){
  if(sql.includes('returning j.*'))return [job];
  if(sql.includes('{vyssea_results}'))job.meta.vyssea_results=JSON.parse(args[2]);
  if(sql.includes('from video where')) {ready=true;assert.match(args[2],/-30.mp4$/);}
  return [{id:'j'}];
}},storage:async()=>({}),key:async()=>'test',sign:(_,method,path)=>'https://storage.test/'+path,verify:async()=>{},
fetcher:async(url,opts)=>{
  if(url.endsWith('/getJsonApiFormat'))return Response.json({code:0,data:graph});
  if(url.endsWith('/create')){creates++;payload=JSON.parse(opts.body);return Response.json({code:0,data:{taskId:task}});}
  if(url.endsWith('/status'))return Response.json({code:0,data:'SUCCESS'});
  if(url.endsWith('/outputs'))return Response.json({code:0,data:files.map(nodeId=>({nodeId,fileUrl:'https://www.runninghub.ai/'+nodeId}))});
  if(opts.method==='PUT'){puts.push(url);return new Response(null);}
  assert.match(url,/\/(148|170)$/);
  return new Response(new Uint8Array([0,0,0,16,102,116,121,112,0,0,0,0]));
}};
assert.equal((await tickGenjutsu(deps)).state,'queued');
assert.equal(payload.workflowId,VYSSEA);
assert.equal(payload.instanceType,'plus');
assert.deepEqual(payload.nodeInfoList.map(x=>[x.nodeId,x.fieldName,x.fieldValue]),[['1','video','a.mp4'],['2','image','b.png'],['159','switch',true],['217','string_b','test prompt']]);
job.runninghub_task_id=task;
files=[172,327,148];
assert.equal((await tickGenjutsu(deps)).state,'awaiting_outputs');
assert.equal(ready,false);
files=[175,170,148];
assert.equal((await tickGenjutsu(deps)).state,'ready');
assert.equal(ready,true);
assert.equal(creates,1);
assert.deepEqual(puts.map(url=>url.slice(-6)),['24.mp4','30.mp4']);
console.log('VYSSEA OK');
