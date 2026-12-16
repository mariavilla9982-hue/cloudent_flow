import assert from 'node:assert/strict';
import fs from 'node:fs';

const core = fs.readFileSync(new URL('../lib/neon-core.js', import.meta.url), 'utf8');
const migration = fs.readFileSync(
  new URL('../db/migrations/20261214230000_neon_atomic_production_schedule.sql', import.meta.url),
  'utf8'
);

const start = core.indexOf('async function scheduleProductionResult');
const end = core.indexOf('\nasync function unscheduleProductionResult', start);
assert.ok(start >= 0 && end > start, 'production scheduling function must exist');
const scheduleFunction = core.slice(start, end);

assert.match(scheduleFunction, /public\.neon_schedule_production_result\(/);
assert.doesNotMatch(scheduleFunction, /insert into public\.schedules/i);
assert.doesNotMatch(scheduleFunction, /insert into public\.job_queue/i);

const scheduleInsert = migration.indexOf('INSERT INTO public.schedules');
const queueInsert = migration.indexOf('INSERT INTO public.job_queue');
const productionUpdate = migration.indexOf('UPDATE public.production_jobs');
assert.ok(scheduleInsert >= 0, 'migration must insert the schedule');
assert.ok(queueInsert > scheduleInsert, 'queue receipt must follow schedule creation in the same function');
assert.ok(productionUpdate > queueInsert, 'parent job is hidden only after the queue receipt exists');
assert.match(migration, /FROM public\.production_jobs[\s\S]*FOR UPDATE;/);
assert.match(migration, /RETURNING id INTO queue_id;/);
assert.match(migration, /IF NOT FOUND OR queue_id IS NULL THEN\s+RAISE EXCEPTION/);
assert.match(migration, /REVOKE ALL ON FUNCTION public\.neon_schedule_production_result/);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.neon_schedule_production_result[\s\S]*TO cloudent_core_api/);

console.log('PASS Neon production schedule and publish job commit atomically');
