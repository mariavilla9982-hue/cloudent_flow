import assert from "node:assert/strict";
import { advancePhoto, completePhoto, photoTicket } from "../lib/neon-face-swap-photo.js";

const userId = "50214ea0-b11e-4720-a083-28716bc903a0";
const id = "c0688f6a-c096-4b91-963e-1c98b1306b3d";
const prefix = userId + "/face-swap-inputs/neon-photo/" + id + "/";
const file = { name:"foto.jpg",type:"image/jpeg",size:8 };
const createFixture = () => {
  let job = null, failCreate = false, createCalls = 0, collected = false;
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
  db.query=async(_sql,params)=>{job=JSON.parse(params[2]);return [];};
  const fetcher=async (url,options)=>{
    const address=String(url);
    if(address.endsWith("upload")){
      assert.ok(options.body instanceof FormData);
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
