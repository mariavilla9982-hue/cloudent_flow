import assert from "node:assert/strict";
import fs from "node:fs";
import { buildInitialMetricsJob, ensureInitialMetricsJob } from "../supabase/functions/cloudent-instagram-publish-recovery/metrics-jobs.ts";

const now = Date.parse("2026-11-28T20:00:00.000Z");
const publishedAt = "2026-11-28T19:00:00.000Z";

const planned = buildInitialMetricsJob("schedule-1", "account-1", publishedAt, [30, 120, 360], now);
assert.equal(planned.job_type, "collect_metrics");
assert.equal(planned.schedule_id, "schedule-1");
assert.equal(planned.platform, "instagram");
assert.equal(planned.platform_account_id, "account-1");
assert.equal(planned.status, "pending");
assert.equal(planned.max_attempts, 10);
assert.deepEqual(planned.payload, { metrics_stage: 0 });
assert.equal(planned.run_at, "2026-11-28T19:30:00.000Z");

const overdue = buildInitialMetricsJob("schedule-2", "account-1", "2026-11-28T18:00:00.000Z", [30], now);
assert.equal(overdue.run_at, new Date(now).toISOString());
const fallback = buildInitialMetricsJob("schedule-3", "account-1", publishedAt, [], now);
assert.equal(fallback.run_at, "2026-11-28T19:30:00.000Z");
const zeroOffset = buildInitialMetricsJob("schedule-4", "account-1", publishedAt, [0], now);
assert.equal(zeroOffset.run_at, new Date(now).toISOString());
assert.throws(() => buildInitialMetricsJob("schedule-5", "account-1", "invalid", [30], now), /invalid_published_at/);

function fakeAdmin({ existing = null, uniqueConflict = false } = {}) {
  let current = existing;
  const inserted = [];
  return {
    inserted,
    from(table) {
      assert.equal(table, "job_queue");
      return {
        select() {
          const query = {
            eq() { return query; },
            limit() { return query; },
            maybeSingle: async () => ({ data: current, error: null })
          };
          return query;
        },
        insert(row) {
          inserted.push(structuredClone(row));
          const query = {
            select() { return query; },
            single: async () => {
              if (uniqueConflict) {
                current = { id: "raced-job", status: "pending" };
                return { data: null, error: { code: "23505" } };
              }
              return { data: { id: "created-job" }, error: null };
            }
          };
          return query;
        }
      };
    }
  };
}

const existingAdmin = fakeAdmin({ existing: { id: "existing-job", status: "done" } });
const existingResult = await ensureInitialMetricsJob(existingAdmin, "schedule-6", "account-1", publishedAt, [30], now);
assert.deepEqual(existingResult, { created: false, id: "existing-job" });
assert.equal(existingAdmin.inserted.length, 0);

const newAdmin = fakeAdmin();
const newResult = await ensureInitialMetricsJob(newAdmin, "schedule-7", "account-1", publishedAt, [30], now);
assert.deepEqual(newResult, { created: true, id: "created-job" });
assert.equal(newAdmin.inserted.length, 1);
assert.equal(newAdmin.inserted[0].payload.metrics_stage, 0);
assert.equal(newAdmin.inserted[0].run_at, "2026-11-28T19:30:00.000Z");

const raceAdmin = fakeAdmin({ uniqueConflict: true });
const raceResult = await ensureInitialMetricsJob(raceAdmin, "schedule-8", "account-1", publishedAt, [30], now);
assert.deepEqual(raceResult, { created: false, id: "raced-job" });
assert.equal(raceAdmin.inserted.length, 1);

const publisherSource = fs.readFileSync(new URL("../supabase/functions/cloudent-instagram-publish-recovery/index.ts", import.meta.url), "utf8");
const receiptIndex = publisherSource.indexOf('payload={...payload,instagram_media_id:mediaId,published_at:new Date().toISOString()}');
const publishedAtIndex = publisherSource.indexOf('const publishedAt=String(payload.published_at||new Date().toISOString());');
const enqueueIndex = publisherSource.indexOf("await ensureInitialMetricsJob(");
const scheduleFinalizeIndex = publisherSource.indexOf('admin.from("schedules").update({status:"published"');
const publishJobDoneIndex = publisherSource.indexOf('admin.from("job_queue").update({status:"done"');
assert(receiptIndex >= 0 && receiptIndex < publishedAtIndex);
assert(publishedAtIndex < enqueueIndex);
assert(enqueueIndex < scheduleFinalizeIndex);
assert(enqueueIndex < publishJobDoneIndex);
assert.match(publisherSource, /if\(!pilotChild\)[\s\S]*?ensureInitialMetricsJob/);

console.log("PASS calendar metrics enqueue: configured offset, overdue offset, default, zero offset, invalid timestamp, idempotent existing job, unique-race recovery and receipt-before-enqueue ordering");
