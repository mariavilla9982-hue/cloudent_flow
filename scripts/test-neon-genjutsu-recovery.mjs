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
