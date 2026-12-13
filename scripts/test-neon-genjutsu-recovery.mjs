import assert from "node:assert/strict";
import { advanceGenjutsuQueue, reconcileGenjutsuCaptureCancel } from "../lib/neon-genjutsu.js";
import { retryNeonOperation } from "../lib/neon-db-recovery.js";

const taskId = "1234567890123456789";
const job = { id:"job", user_id:"owner", runninghub_task_id:taskId, meta:{} };
const media = new Uint8Array([0,0,0,16,102,116,121,112,0,0,0,0]);
let saved = false;
let claimCount = 0;
let cancelCalls = 0;
let cancelResponse = { code:817 };
let dbHealthy = true;
const calls = [];
const deps = {
  key:async () => "simulated",
  storage:async () => ({}),
  sign:() => "https://storage.test/object",
  verify:async (_,path,size) => {
    assert.match(path,/owner\/production-results\/neon-genjutsu/);
    assert.equal(size,media.length);
    calls.push("verified");
  },
  db:{
    async query(sql,args) {
      if (sql.includes("returning j.*")) {
        claimCount++;
        if (claimCount === 2) {
          assert.equal(saved,true);
          calls.push("next");
        }
        return claimCount === 1 ? [job] : [];
      }
      if (sql.includes("from video where")) {
        assert.equal(calls.at(-1),"verified");
        if (!dbHealthy) throw Object.assign(new Error("connection lost"),{ code:"08006" });
        assert.equal(args[4],taskId);
        assert.equal(args[5],"RUNNING");
        saved = true;
        calls.push("persisted");
        return [{ id:job.id }];
      }
      if (sql.includes("for update skip locked")) return saved ? [job] : [];
      if (sql.includes("neon_capture_cancel_state")) calls.push(args[2]);
      return [];
    }
  },
  fetcher:async (url,options) => {
    if (url.endsWith("/status")) return Response.json({ code:0,data:"RUNNING" });
    if (url.endsWith("/outputs")) return Response.json({ code:0,data:[
      { nodeId:"481",fileUrl:"https://www.runninghub.ai/wrong" },
      { nodeId:"482",fileUrl:"https://www.runninghub.ai/result" }
    ] });
    if (url.endsWith("/result")) return new Response(media,{ headers:{ "Content-Type":"video/mp4" } });
    if (url.startsWith("https://storage.test/")) return new Response(null,{ status:200 });
    if (url.endsWith("/cancel")) {
      assert.equal(saved,true);
      assert.equal(JSON.parse(options.body).taskId,taskId);
      cancelCalls++;
      return Response.json(cancelResponse);
    }
    throw new Error("Unexpected request: " + url);
  }
};

const outcome = await advanceGenjutsuQueue(deps);
assert.equal(outcome.state,"ready");
assert.equal(outcome.cancellation,"refused");
assert.deepEqual(calls,["verified","persisted","next","refused"]);
assert.equal(cancelCalls,1);

cancelResponse = { code:0 };
assert.equal(await reconcileGenjutsuCaptureCancel(deps),"requested");
job.meta.neon_capture_cancel_state = "requested";
assert.equal(await reconcileGenjutsuCaptureCancel(deps),"pending");
assert.equal(cancelCalls,2);
assert.equal(await reconcileGenjutsuCaptureCancel({
  ...deps,fetcher:async url => {
    assert(url.endsWith("/status"));
    return Response.json({ code:0,data:"CANCEL" });
  }
}),"CANCELED");
assert.equal(cancelCalls,2);

saved = false;
dbHealthy = false;
claimCount = 0;
await assert.rejects(() => advanceGenjutsuQueue(deps),{ code:"08006" });
assert.equal(saved,false);
assert.equal(claimCount,1);
assert.equal(cancelCalls,2);

let attempts = 0;
assert.equal(await retryNeonOperation(async () => {
  if (++attempts === 1) throw Object.assign(new Error("connection lost"),{ code:"08006" });
  return "resumed";
}),"resumed");
assert.equal(attempts,2);
await assert.rejects(() => retryNeonOperation(async () => {
  attempts++;
  throw Object.assign(new Error("invalid column"),{ code:"42703" });
}),{ code:"42703" });
assert.equal(attempts,3);

const { genjutsuViewAddress, watchGenjutsuOutput } = await import("../lib/neon-genjutsu-output.js");
const channel = "wss://www.runninghub.ai/ws?Rh-Comfy-Auth=test&Rh-Identify=fixture&clientId=fixture";
const executed = (id,node,filename) => JSON.stringify({ type:"executed",data:{
  prompt_id:id,node,output:{ videos:[{ filename,subfolder:"clones",type:"output" }] }
} });
class PreviewSocket extends EventTarget {
  constructor(url) {
    super();
    assert.equal(url,channel);
    queueMicrotask(() => {
      for (const data of [
        executed("9876543210123456789","482","wrong-task.mp4"),
        executed(taskId,"481","wrong-node.mp4"),
        executed(taskId,"482","../wrong.mp4"),
        executed(taskId,"482","final.mp4")
      ]) this.dispatchEvent(new MessageEvent("message",{ data }));
    });
  }
  close() {}
}
const captured = await watchGenjutsuOutput(channel,taskId,{ Socket:PreviewSocket,timeout:100 });
assert.deepEqual(captured,{filename:"final.mp4",subfolder:"clones",taskId,nodeId:"482"});
assert.equal(await watchGenjutsuOutput("wss://example.com/ws?Rh-Comfy-Auth=test",taskId,{ Socket:PreviewSocket }),null);
assert.equal(genjutsuViewAddress(channel,captured,"9876543210123456789"),null);
const view = new URL(genjutsuViewAddress(channel,captured,taskId));
assert.equal(view.pathname,"/view");
assert.equal(view.searchParams.get("filename"),"final.mp4");

saved = false;
dbHealthy = true;
claimCount = 0;
calls.length = 0;
const query = deps.db.query;
const fetcher = deps.fetcher;
const fromSocket = await advanceGenjutsuQueue({
  ...deps,
  watchOutput:async (address,id) => {
    assert.equal(address,channel);
    assert.equal(id,taskId);
    return captured;
  },
  db:{ async query(sql,args) {
    if (sql.includes("jsonb_build_object('neon_capture_file'")) {
      assert.deepEqual(JSON.parse(args[2]),captured);
      assert.equal(args[3],taskId);
      calls.push("checkpoint");
      return [{ id:job.id }];
    }
    return query(sql,args);
  } },
  async fetcher(url,options) {
    if (url.endsWith("/outputs")) return Response.json({ code:804,data:{ netWssUrl:channel } });
    if (url === view.href) {
      assert.equal(calls.at(-1),"checkpoint");
      return new Response(media,{ headers:{ "Content-Type":"video/mp4" } });
    }
    return fetcher(url,options);
  }
});
assert.equal(fromSocket.state,"ready");
assert.deepEqual(calls.slice(0,4),["checkpoint","verified","persisted","next"]);

const { genjutsuFailureDetail } = await import("../lib/neon-genjutsu.js");
assert.equal(genjutsuFailureDetail({code:805,data:{failedReason:{
  node_id:"482",exception_type:"OutOfMemoryError",exception_message:"CUDA out of memory secret=example"
}}}),"Memória da GPU insuficiente no RunningHub. Nó 482.");
assert.equal(genjutsuFailureDetail({code:805,data:{failedReason:{exception_message:"private data https://example.com/token"}}}),null);
assert.equal(await reconcileGenjutsuCaptureCancel({
  ...deps,fetcher:async (url,options) => {
    assert.equal(JSON.parse(options.body).taskId,taskId);
    if (url.endsWith("/status")) return Response.json({code:0,data:"RUNNING"});
    assert(url.endsWith("/openapi/v2/query"));
    return Response.json({status:"CANCELED",taskId});
  }
}),"CANCELED");
assert.equal(cancelCalls,2);

class FailedPreviewSocket extends EventTarget {
  constructor() {
    super();
    queueMicrotask(() => {
      for (const prompt_id of ["9876543210123456789",taskId]) {
        this.dispatchEvent(new MessageEvent("message",{ data:JSON.stringify({
          type:"execution_error",data:{ prompt_id,node_id:"482",exception_type:"OutOfMemoryError" }
        }) }));
      }
      this.dispatchEvent(new Event("close"));
    });
  }
  close() {}
}
const failures = [];
assert.equal(await watchGenjutsuOutput(channel,taskId,{
  Socket:FailedPreviewSocket,timeout:100,onFailure:event => failures.push(genjutsuFailureDetail({failedReason:event}))
}),null);
assert.deepEqual(failures,["Memória da GPU insuficiente no RunningHub. Nó 482."]);

const missingAfterStop = async (url,options) => {
  assert.equal(JSON.parse(options.body).taskId,taskId);
  if (url.endsWith("/status")) return Response.json({code:807});
  assert(url.endsWith("/openapi/v2/query"));
  return Response.json({});
};
assert.equal(await reconcileGenjutsuCaptureCancel({...deps,fetcher:missingAfterStop}),"pending");
job.meta.neon_cancel_observation = { legacyCode:807,v2Status:null };
assert.equal(await reconcileGenjutsuCaptureCancel({...deps,fetcher:missingAfterStop}),"unverified");
assert.equal(cancelCalls,2);
