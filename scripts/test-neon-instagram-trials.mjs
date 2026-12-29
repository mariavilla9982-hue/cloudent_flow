import assert from "node:assert/strict";
import test from "node:test";
import { processNeonInstagramTrials } from "../lib/neon-instagram-trials.js";

const target = { id: "target", externalId: "ig", username: "jujuh", credential: "meta" };
const job = {
  id: "trial", account_id: target.id, account_config: { username: target.username },
  external_account_id: target.externalId, captions_paused: true,
  caption: "hidden caption", attempt_count: 1, max_attempts: 8, storage_path: "video",
  graduation_strategy: "manual"
};

function run({ permission = false, jobs = [job], failPublish = false } = {}) {
  const calls = [];
  const app = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("with candidates")) {
        assert.match(sql, /instagram_trial_block_reason/);
        assert.match(sql, /for update of t skip locked/);
        return jobs;
      }
      if (sql.includes("'publish_started_at',now()")) {
        assert.match(sql, /t.scheduled_at<=now\(\)/);
        assert.match(sql, /instagram_trial_block_reason/);
        assert.match(sql, /s.instagram_media_id is null/);
        return permission ? [{ id: job.id }] : [];
      }
      return [{ id: job.id }];
    }
  };
  const promise = processNeonInstagramTrials({
    app, workspace: "workspace", targets: [target], graphBase: () => "base",
    getVideoUrl: async () => "video-url", getToken: async () => "token",
    graph: async (base, path, token, method, params) => {
      calls.push({ path, method, params });
      if (path === "ig/media") return { id: "container" };
      if (path === "ig/media_publish") {
        if (failPublish) throw new Error("timeout");
        return { id: "media" };
      }
      return { status_code: "FINISHED" };
    }
  });
  return { calls, promise };
}

test("prepares a Trial without publishing early and respects caption policy", async () => {
  const { calls, promise } = run();
  assert.equal((await promise).processed[0].state, "container_ready");
  const { params } = calls.find(call => call.path === "ig/media");
  assert.deepEqual(JSON.parse(params.trial_params), { graduation_strategy: "MANUAL" });
  assert.equal(params.caption, "");
  assert.equal(params.share_to_feed, "false");
  assert.equal(calls.some(call => call.path === "ig/media_publish"), false);
});

test("records the receipt after an authorized send without recreating the container", async () => {
  const { calls, promise } = run({
    permission: true, jobs: [{ ...job, container_id: "container", meta: { neon_trial_container: true, caption_suppressed: true } }]
  });
  assert.deepEqual((await promise).processed[0], { id: "trial", state: "published", instagram_media_id: "media" });
  assert.equal(calls.filter(call => call.path === "ig/media").length, 0);
  assert.equal(calls.filter(call => call.path === "ig/media_publish").length, 1);
});

test("keeps an uncertain send pending confirmation and never sends a normal Reel", async () => {
  const { calls, promise } = run({ permission: true, failPublish: true });
  assert.equal((await promise).processed[0].state, "confirmation_required");
  assert.equal(calls.filter(call => call.path === "ig/media_publish").length, 1);
  assert.equal(calls.at(-1).params[2], "publishing");
});
