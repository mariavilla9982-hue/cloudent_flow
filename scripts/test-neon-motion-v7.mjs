import assert from "node:assert/strict";
import { tickGenjutsu } from "../lib/neon-genjutsu.js";

const id = "a1111111-1111-4111-8111-111111111111";
const owner = "b2222222-2222-4222-8222-222222222222";
const taskId = "2130000000000000000";
const job = {
  id,user_id:owner,original_storage_path:owner+"/video",frame_storage_path:owner+"/frame",
  original_size_bytes:100,frame_size_bytes:200,meta:{ neon_motion_v7:true }
};
const graph = {
  275:{class_type:"VHS_LoadVideo",inputs:{video:""}},
  299:{class_type:"LoadImage",inputs:{image:""}},
  285:{class_type:"VHS_VideoCombine"},
  384:{class_type:"SaveVideo"}
};
let receipt, createCalls = 0, outputSaved, failGraph = true, capacity = false, block = false;
const verified = [];
const deps = {
  key:async () => "test",
  gemini:async () => { throw Error("Motion V7 should never use Gemini"); },
  storage:async () => ({}),
  sign:(_,method,path) => "https://test.invalid/"+method+"/"+path,
  verify:async (_,path,size) => { verified.push([path,size]); },
  db:{ async query(sql,params) {
    if (sql.includes("with candidate")) return [structuredClone(job)];
    if (sql.includes("status='uploading'")) return block ? [] : [{id}];
    if (sql.includes("runninghub_task_id=$3,status='queued'")) receipt = params[2];
    if (sql.includes("with owned")) {
      outputSaved = params;
      return [{id}];
    }
    return [];
  }},
  async fetcher(url,options) {
    if (url.endsWith("getJsonApiFormat")) {
      assert.equal(JSON.parse(options.body).workflowId,"2110721194974982146");
      return Response.json({code:0,data:{prompt:JSON.stringify(failGraph ? {...graph,299:{class_type:"Other"}} : graph)}});
    }
    if (url.endsWith("/create")) {
      createCalls++;
      const {workflowId,instanceType,nodeInfoList} = JSON.parse(options.body);
      assert.equal(workflowId,"2110721194974982146");
      assert.equal(instanceType,"ultra");
      assert.deepEqual(nodeInfoList,[
        {nodeId:"275",fieldName:"video",fieldValue:"https://test.invalid/GET/"+owner+"/video"},
        {nodeId:"299",fieldName:"image",fieldValue:"https://test.invalid/GET/"+owner+"/frame"}
      ]);
      return Response.json(capacity ? {code:421,msg:"TASK_QUEUE_MAXED"} : {code:0,data:{taskId}});
    }
    if (url.endsWith("/status")) return Response.json({code:0,data:"RUNNING"});
    if (url.endsWith("/outputs")) return Response.json({code:0,data:[
      {nodeId:"482",fileUrl:"https://www.runninghub.ai/wrong.mp4"},
      {nodeId:"384",fileUrl:"https://www.runninghub.ai/right.mp4"}
    ]});
    if (url.endsWith("/right.mp4")) return new Response(new Uint8Array([0,0,0,8,102,116,121,112]));
    assert.equal(url,"https://test.invalid/PUT/"+owner+"/production-results/neon-motion-v7/"+id+".mp4");
    return new Response();
  }
};
assert.equal((await tickGenjutsu(deps)).error,"motion_v7_nodes_invalid");
assert.equal(createCalls,0);
assert.equal(verified.length,0);
failGraph = false;
block = true;
assert.equal((await tickGenjutsu(deps)).error,"runninghub_dispatch_unconfirmed");
assert.equal(createCalls,0);
block = false;
capacity = true;
assert.equal((await tickGenjutsu(deps)).state,"provider_capacity");
capacity = false;
assert.equal((await tickGenjutsu(deps)).state,"queued");
assert.equal(receipt,taskId);
assert.deepEqual(verified.slice(-2),[[job.original_storage_path,100],[job.frame_storage_path,200]]);
job.runninghub_task_id = taskId;
assert.equal((await tickGenjutsu(deps)).state,"ready");
assert.deepEqual(outputSaved.slice(3),[8,taskId,"RUNNING","384","motion-v7"]);
assert.equal(createCalls,2);
console.log("V7 mapping, lease guard, capacity retry, task receipt, and verified MP4 capture passed");
