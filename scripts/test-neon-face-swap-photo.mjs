import assert from "node:assert/strict";
import { advancePhoto, completePhoto, neonPhotoOptions, photoTicket } from "../lib/neon-face-swap-photo.js";

const userId = "50214ea0-b11e-4720-a083-28716bc903a0";
const id = "c0688f6a-c096-4b91-963e-1c98b1306b3d";
const prefix = userId + "/face-swap-inputs/neon-photo/" + id + "/";
const file = { name:"foto.jpg",type:"image/jpeg",size:8 };
const pinnedFile={id:"5f1a6c88-308c-43a0-8ff9-fb63cd6712ac",model_key:"jujuh",
  storage_path:userId+"/genjutsu-v3/fixed-jujuh.jpg",mime_type:"image/jpeg",size_bytes:8};
const PINNED_BYTES=Uint8Array.from([7,6,5,4,3,2,1,0]);
const createFixture = (pinned=false) => {
  let job = null, failCreate = false, createCalls = 0, collected = false;
  let copiedModel;
  const db = async (sql,...args) => {
    const statement=sql.join(" ");
    if (statement.includes("insert into public.face_swap_jobs")){
      job ||= {id,user_id:userId,original_storage_path:prefix+"model.jpg",frame_storage_path:prefix+"target.jpg",original_size_bytes:8,frame_size_bytes:8,status:"cancelled",meta:JSON.parse(args.at(-1))};
      return [];
    }
    if (statement.includes("select original_storage_path")||statement.includes("select id,original_storage_path"))return job?[job]:[];
    if(statement.includes("set status='waiting'")){job.status="waiting";job.meta.stage="face_swap";return [];}
    if (statement.includes("with gate"))return ["waiting","queued","running","uploading"].includes(job.status)?[structuredClone(job)]:[];
    return [];
  };
  db.query=async(sql,params)=>{
    if(sql.includes("genjutsu_v3_models")){
      assert.equal(params[0],userId);
      return pinned?[pinnedFile]:[];
    }
    job=JSON.parse(params[2]);return [];
  };
  const fetcher=async (url,options)=>{
    const address=String(url);
    if(address.endsWith("upload")){
      assert.ok(options.body instanceof FormData);
      if(pinned)assert.deepEqual(new Uint8Array(await options.body.get("file").arrayBuffer()),PINNED_BYTES);
      return Response.json({code:0,data:{fileName:"api/model.jpg"}});
    }
    if(address.endsWith("create")){
      createCalls++;
      assert.equal(job.status,"uploading");
      assert.ok(job.meta.dispatch_intent);
      const payload=JSON.parse(options.body);
      assert.equal(payload.workflowId,"2111452526003380225");
      assert.deepEqual(payload.nodeInfoList.map(n=>n.nodeId),["23","17"]);
      assert.equal(payload.nodeInfoList[0].fieldValue,"api/model.jpg");
      if(failCreate)throw Error("Simulated uncertain response");
      return Response.json({code:0,data:{taskId:"2120121231234567890"}});
    }
    if(address.endsWith("outputs")){
      return Response.json({code:0,data:[{nodeId:"111",fileUrl:"https://rh-images.xiaoyaoyou.com/wrong.jpg"},{nodeId:"240",fileUrl:"https://rh-images.xiaoyaoyou.com/result.jpg"}]});
    }
    assert.ok(!address.endsWith("wrong.jpg"));
    if(address.endsWith("fixed-jujuh.jpg"))return new Response(PINNED_BYTES,{headers:{"Content-Type":"image/jpeg"}});
    if(address.endsWith("model.jpg")&&pinned){
      if(options?.method==="PUT"){
        copiedModel=new Uint8Array(options.body);
        return new Response(null,{status:200});
      }
      return new Response(copiedModel,{headers:{"Content-Type":"image/jpeg"}});
    }
    if(options?.method==="PUT"){
      assert.ok(address.endsWith("result.jpg"));
      collected=true;
      return new Response(null,{status:200});
    }
    return new Response(new Uint8Array(8),{headers:{"Content-Type":"image/jpeg"}});
  };
  return { deps:{db,storage:async()=>({}),sign:(_cfg,method,path)=>"https://fixture.test/"+path,key:async()=>"fixture-running-key",verify:async()=>8,fetcher},
    job:()=>job, calls:()=>createCalls, saved:()=>collected, ambiguous:()=>{failCreate=true;} };
};
async function upload(fixture){
  const ticket=await photoTicket(fixture.deps,userId,{job_id:id,character_id:"custom",original:file,reference:file});
  assert.equal(ticket.status,200);
  assert.equal(ticket.body.reference.path,prefix+"target.jpg");
  assert.equal(fixture.job().status,"cancelled");
  assert.equal((await completePhoto(fixture.deps,userId,id)).status,200);
}
const photo=createFixture();
await upload(photo);
await advancePhoto(photo.deps,userId);
assert.equal(photo.job().runninghub_task_id,"2120121231234567890");
await advancePhoto(photo.deps,userId);
assert.equal(photo.job().status,"ready");
assert.equal(photo.calls(),1);
assert.ok(photo.saved());
const ambiguous=createFixture();
await upload(ambiguous);
ambiguous.ambiguous();
await advancePhoto(ambiguous.deps,userId);
await advancePhoto(ambiguous.deps,userId);
assert.equal(ambiguous.job().meta.dispatch_uncertain,true);
assert.equal(ambiguous.calls(),1);
console.log("Photo upload, provider nodes, result saving and non-replay passed");


const fixed=createFixture(true);
const choices=await neonPhotoOptions(fixed.deps,userId);
assert.equal(choices.find(option=>option.id==="jujuh").photo_id,pinnedFile.id);
assert.ok(choices.find(option=>option.id==="jujuh").preview_url.endsWith("fixed-jujuh.jpg"));
const outdated=await photoTicket(fixed.deps,userId,{job_id:id,character_id:"jujuh",photo_id:"old-photo",reference:file});
assert.equal(outdated.status,409);
const ticket=await photoTicket(fixed.deps,userId,{job_id:id,character_id:"jujuh",photo_id:pinnedFile.id,reference:file});
assert.equal(ticket.status,200);
assert.equal(ticket.body.model_selected,true);
assert.equal(ticket.body.original,undefined);
assert.equal(fixed.job().meta.fixed_photo_id,pinnedFile.id);
assert.equal((await completePhoto(fixed.deps,userId,id)).status,200);
await advancePhoto(fixed.deps,userId);
assert.equal(fixed.calls(),1);
console.log("Pinned photo supplied to the identity node, and outdated selection rejected");

const batchVideo={name:"clip.mp4",type:"video/mp4",size:32};
let batchJob, queuedChild, bytesForModel;
const batchDb=async (strings,...args)=>{
  const sql=strings.join(" ");
  if(sql.includes("insert into public.face_swap_jobs")){
    assert.equal(args[2],prefix+"video");
    assert.equal(args[5],batchVideo.size);
    batchJob ||= {id,user_id:userId,original_storage_path:args[2],original_size_bytes:args[5],
      frame_storage_path:args[6],frame_size_bytes:args[9],status:"cancelled",meta:JSON.parse(args.at(-1))};
    return [];
  }
  if(sql.includes("select original_storage_path")||sql.includes("select id,original_storage_path"))return [batchJob];
  if(sql.includes("set status='waiting'")){batchJob.status="waiting";batchJob.meta.stage="face_swap";return [];}
  if(sql.includes("with gate"))return [structuredClone(batchJob)];
  return [];
};
batchDb.query=async (sql,args)=>{
  if(sql.includes("genjutsu_v3_models"))return [pinnedFile];
  if(sql.includes("insert into public.production_jobs")){
    assert.ok(sql.includes("original_storage_path"));
    assert.equal(args[2],prefix+"result.jpg");
    const meta=JSON.parse(args[6]);
    assert.equal(meta.source_duration_seconds,5);
    assert.equal(meta.workflow_key,"genjutsu");
    queuedChild=meta;
    return [{id}];
  }
  batchJob=JSON.parse(args[2]);
  return [];
};
const batchFetch=async (url,options)=>{
  const address=String(url);
  if(address.includes("generativelanguage"))return Response.json({supportedGenerationMethods:["generateContent"]});
  if(address.endsWith("getJsonApiFormat"))return Response.json({code:0,data:{
    "970":{class_type:"VHS_LoadVideo",inputs:{video:""}}, "496":{class_type:"LoadImage",inputs:{image:""}},
    "910":{class_type:"PrimitiveStringMultiline",inputs:{value:""}}, "482":{class_type:"VHS_VideoCombine"}
  }});
  if(address.endsWith("fixed-jujuh.jpg"))return new Response(PINNED_BYTES,{headers:{"Content-Type":"image/jpeg"}});
  if(address.endsWith("model.jpg")&&options?.method==="PUT"){bytesForModel=new Uint8Array(options.body);return new Response(null);}
  if(address.endsWith("model.jpg"))return new Response(bytesForModel,{headers:{"Content-Type":"image/jpeg"}});
  if(address.endsWith("upload")){
    assert.deepEqual(new Uint8Array(await options.body.get("file").arrayBuffer()),PINNED_BYTES);
    return Response.json({code:0,data:{fileName:"fixed-model.jpg"}});
  }
  if(address.endsWith("create")){
    const body=JSON.parse(options.body);
    assert.equal(body.nodeInfoList[0].fieldValue,"fixed-model.jpg");
    assert.ok(body.nodeInfoList[1].fieldValue.endsWith("/target.jpg"));
    return Response.json({code:0,data:{taskId:"2120121231234567890"}});
  }
  if(address.endsWith("outputs"))return Response.json({code:0,data:[{nodeId:"240",fileUrl:"https://rh-images.xiaoyaoyou.com/result.jpg"}]});
  if(options?.method==="PUT")return new Response(null);
  if(address.endsWith("result.jpg"))return new Response(PINNED_BYTES,{headers:{"Content-Type":"image/jpeg"}});
  throw Error("Unexpected test request "+address);
};
const verified=[];
const batchDeps={db:batchDb,storage:async()=>({}),sign:(_c,_m,path)=>"https://fixture.test/"+path,
  verify:async(_c,path)=>verified.push(path), key:async()=>"fixture",gemini:async()=>{throw Error("Face Swap queried Gemini");},fetcher:batchFetch};
const batch=await photoTicket(batchDeps,userId,{job_id:id,source:"face_swap_natural",workflow_key:"genjutsu",
  character_id:"jujuh",duration_seconds:5,original:batchVideo,reference:file});
assert.equal(batch.status,200);
assert.equal(batch.body.original.path,prefix+"video");
assert.equal(batch.body.reference.path,prefix+"target.jpg");
assert.equal((await completePhoto(batchDeps,userId,id)).status,200);
assert.deepEqual(verified,[prefix+"video",prefix+"target.jpg",prefix+"model.jpg"]);
await advancePhoto(batchDeps,userId);
assert.equal(batchJob.status,"queued");
await advancePhoto(batchDeps,userId);
assert.ok(queuedChild);
console.log("Batch upload verified separate video, frame and fixed model, and passed Face Swap output to Genjutsu");

const separate = createFixture();
await upload(separate);
const calls = [];
let rejectsShared = true;
const sharedOnly = {
  ...separate.deps,
  fetcher:async (url,options) => {
    if (String(url).endsWith("/queue/status")) {
      const isolated = options.headers.Authorization === "Bearer independent-face-key";
      calls.push(isolated ? "independent" : "shared");
      return Response.json({code:0,data:{concurrentLimit:1,totalCurrentTasks:isolated?0:1}});
    }
    calls.push(String(url).split("/").at(-1));
    if(rejectsShared && String(url).endsWith("/create") && options.headers.Authorization==="Bearer fixture-running-key")
      return Response.json({code:421,msg:"TASK_QUEUE_MAXED"});
    return separate.deps.fetcher(url,options);
  }
};
assert.equal((await advancePhoto(sharedOnly,userId)).state,"provider_capacity");
assert.equal(separate.job().status,"waiting");
assert.ok(calls.indexOf("create")<calls.indexOf("shared"),"only a provider rejection can defer the Face Swap");
const sameKey = createFixture();
await upload(sameKey);
await advancePhoto({...sameKey.deps,fetcher:async(url,options)=>{
  if(String(url).endsWith("/queue/status")) return Response.json({code:0,data:{concurrentLimit:1,totalCurrentTasks:1}});
  return sameKey.deps.fetcher(url,options);
}},userId);
assert.equal(sameKey.job().status,"queued");
assert.equal(sameKey.job().meta.runninghub_credential,"shared");
const exclusive = {...sharedOnly,faceSwapKey:async()=>"independent-face-key"};
await advancePhoto(exclusive,userId);
assert.equal(separate.job().meta.runninghub_credential,"face_swap");
assert.equal(separate.job().meta.provider_queue_waiting,false);
await advancePhoto({...exclusive,key:async()=>{throw Error("task changed API keys");}},userId);
assert.equal(separate.job().status,"ready");
assert.equal(separate.calls(),1);
console.log("Shared pool saturation is isolated, dedicated credential dispatches and remains pinned");
