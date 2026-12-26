import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createGenjutsuReceipt, tickGenjutsu, uploadGenjutsuMedia } from "../lib/neon-genjutsu.js";
import { createManualGenjutsuPrompt, genjutsuFingerprint, genjutsuExecutionInputs } from "../supabase/functions/_shared/genjutsu-gemini.ts";

const id = "1234567890123456789";
const duration = 10.122494;
const key = "test-secret-never-log";
const prompt = await createManualGenjutsuPrompt("Mock prompt for dispatch validation only.",duration,"test");
const video = process.argv[2] ? await readFile(process.argv[2]) : Buffer.from("test video");
const photo = process.argv[3] ? await readFile(process.argv[3]) : Buffer.from("test photo");
assert.match(await genjutsuFingerprint(new Blob([video],{type:"video/mp4"}),new Blob([photo],{type:"image/webp"}),duration),/^[a-f0-9]{64}$/);
const input = await genjutsuExecutionInputs("2124648844280733698","https://media.test/video.mp4","https://media.test/frame.webp",prompt);
assert.equal(input.instanceType,"ultra");
assert.deepEqual(input.nodeInfoList.map(x=>x.nodeId),["970","496","910"]);

async function test(body, expected, options={}) {
  let creates=0,reads=0;
  const r = await createGenjutsuReceipt(key,input,async (url,init)=>{
    const request = JSON.parse(init.body);
    if(url.endsWith("/create")){
      creates++;
      assert.equal(request.apiKey,key);
      assert.equal(request.instanceType,"ultra");
      assert.deepEqual(request.nodeInfoList,input.nodeInfoList);
      assert.ok(init.signal instanceof AbortSignal);
      if(options.error) throw Object.assign(new Error("sensitive data"),{name:options.error});
      if(options.invalid) return new Response("not JSON",{status:502});
      return Response.json(body,{status:options.http||200});
    }
    if(url.endsWith("/status")){
      reads++;
      assert.equal(request.taskId,id);
      return Response.json(options.status||{code:0,data:"RUNNING"});
    }
    throw new Error("unexpected URL");
  });
  assert.equal(r.kind,expected);
  assert.equal(creates,1);
  assert.equal(reads,options.reads||0);
  assert.ok(!JSON.stringify(r).includes(key));
  assert.ok(!JSON.stringify(r).includes("sensitive data"));
  return r;
}
assert.equal((await test({code:0,data:{taskId:id}},"accepted")).task,id);
assert.equal((await test({taskId:id,status:"RUNNING"},"accepted",{reads:1})).task,id);
assert.equal((await test({code:813,data:{taskId:id}},"accepted",{reads:1})).task,id);
assert.equal((await test({taskId:id,status:"RUNNING"},"uncertain",{reads:1,status:{code:807}})).diagnostic.candidate_task_id,id);
await test({taskId:"1111111111111111111",data:{taskId:id},code:0},"uncertain");
await test({code:0,data:{taskId:1234567890123456789}},"uncertain");
for (const [code,msg] of [[801,"APIKEY_UNSUPPORTED_FREE_USER"],[416,"TASK_CREATE_FAILED_BY_NOT_ENOUGH_WALLET"],[435,"TASK_USER_EXCLAPI_INSTANCE_NOT_FOUND"],[803,"APIKEY_INVALID_NODE_INFO"]]) {
  assert.equal((await test({code,msg},"rejected")).diagnostic.provider_code,code);
}
await test({code:421,msg:"TASK_QUEUE_MAXED"},"capacity");
await test({code:814,msg:"PERSONAL_QUEUE_COUNT_LIMIT"},"capacity");
await test({code:500,msg:"UNKNOWN_ERROR"},"uncertain");
await test({code:801,msg:"sensitive data"},"uncertain");
await test({code:801,msg:"APIKEY_UNSUPPORTED_FREE_USER"},"uncertain",{http:502});
await test(null,"uncertain",{error:"TimeoutError"});
await test(null,"uncertain",{error:"TypeError"});
await test(null,"uncertain",{invalid:true});

async function workerScenario(body, expected, alreadyUncertain=false){
  const job={id:"test",user_id:"owner",original_storage_path:"owner/video.mp4",frame_storage_path:"owner/frame.webp",original_mime_type:"video/mp4",frame_mime_type:"image/webp",original_size_bytes:video.length,frame_size_bytes:photo.length,
    meta:{genjutsu_prompt:prompt,source_duration_seconds:duration,...(alreadyUncertain?{pipeline_dispatch_intent:"persisted"}:{})}};
  const queries=[];let creates=0,uploads=0;
  const result=await tickGenjutsu({db:{async query(sql,args){queries.push({sql,args});if(sql.includes("returning j.*"))return [job];if(sql.includes("returning id"))return [{id:job.id}];return []}},
    storage:async()=>({}),sign:(_,method,path)=>"https://media.test/"+path,key:async()=>key,
    fetcher:async(url,init)=>{
      if(url.startsWith("https://media.test/"))return new Response(url.endsWith(".mp4")?video:photo);
      if(url.endsWith("/upload")){
        uploads++;assert.equal(init.body.get("apiKey"),key);assert.equal(init.body.get("fileType"),"input");
        const f=init.body.get("file");assert.ok(f.size>0);assert.ok(f.name==="video.mp4"||f.name==="image.webp");
        return Response.json({code:0,data:{fileName:"api/"+f.name,fileType:"input"}});
      }
      assert.ok(url.endsWith("/create"));creates++;
      const req=JSON.parse(init.body);
      assert.equal(req.nodeInfoList[0].fieldValue,"api/video.mp4");assert.equal(req.nodeInfoList[1].fieldValue,"api/image.webp");
      assert.equal(req.nodeInfoList[2].fieldValue,prompt.prompt);
      return Response.json(body)
    }
  });
  assert.equal(result.state,expected);
  assert.equal(creates,alreadyUncertain?0:1);assert.equal(uploads,alreadyUncertain?0:2);
  if(expected==="queued")assert.ok(queries.some(x=>x.sql.includes("set runninghub_task_id=$3")&&x.args[2]===id));
  if(expected==="rejected")assert.ok(queries.some(x=>x.sql.includes("retry_scope_hold")&&x.sql.includes("REJECTED")));
  if(expected==="dispatch_unconfirmed"&&!alreadyUncertain)assert.ok(queries.some(x=>x.sql.includes("runninghub_dispatch_diagnostic")&&x.sql.includes("retry_scope_hold")));
}
await workerScenario({code:0,data:{taskId:id}},"queued");
await workerScenario({code:801,msg:"APIKEY_UNSUPPORTED_FREE_USER"},"rejected");
await workerScenario({code:500},"dispatch_unconfirmed");
await workerScenario({code:0,data:{taskId:id}},"dispatch_unconfirmed",true);
console.log("All dispatch receipt and worker scenarios passed; no external requests.");


let posts=0;
await assert.rejects(()=>uploadGenjutsuMedia({token:key,address:"https://media.test/video.mp4",type:"video/mp4",size:4,kind:"video",fetcher:async(url)=>{if(url.endsWith("/upload"))posts++;return new Response("x")}}),{message:"genjutsu_media_size_mismatch"});
assert.equal(posts,0);
await assert.rejects(()=>uploadGenjutsuMedia({token:key,address:"https://media.test/video.mp4",type:"video/mp4",size:1,kind:"video",fetcher:async(url)=>url.endsWith("/upload")?Response.json({code:0,data:{fileName:"../../private.mp4"}}):new Response("x")}),{message:"runninghub_media_upload_failed"});
console.log("PASS native upload integrity and unsafe receipt rejection");
