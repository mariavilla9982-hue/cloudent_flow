import { neon } from "@neondatabase/serverless";
import { neonSession } from "./neon-auth.js";
import { sameAppOrigin } from "./app-origins.js";
import { advancePhoto, completePhoto, neonPhotoCharacters, photoTicket } from "./neon-face-swap-photo.js";
import { createDecipheriv, createHash, createHmac, createPublicKey, randomUUID, timingSafeEqual, verify as verifySignature } from "node:crypto";

const json = (res, status, body) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(body));
};

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const workspaceId = () => String(process.env.CF_NEON_ADMIN_WORKSPACE_ID || "").trim();

function parseBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

function credentialStore() {
  const url = String(process.env.NEON_DATABASE_URL || "").trim();
  const hex = String(process.env.CF_CREDENTIALS_ENCRYPTION_KEY || "").trim();
  if (!url || !/^[a-f0-9]{64}$/i.test(hex)) throw new Error("credential_store_not_configured");
  return { db: neon(url), key: Buffer.from(hex, "hex") };
}
async function readCredential(name) {
  const { db, key } = credentialStore();
  const rows = await db`select ciphertext,nonce,auth_tag from cloudent_private.api_credentials where credential_key=${name} limit 1`;
  if (!rows[0]) throw new Error("credential_missing");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(rows[0].nonce, "base64"));
  decipher.setAuthTag(Buffer.from(rows[0].auth_tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(rows[0].ciphertext, "base64")), decipher.final()]).toString("utf8");
}
async function runningHubKey() {
  try { return await readCredential("runninghub_api_key"); }
  catch (error) {
    if (error?.message === "credential_missing") return null;
    throw error;
  }
}

async function runningHubGet(key, path, body) {
  const response = await fetch("https://www.runninghub.ai" + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000)
  });
  const data = await response.json().catch(() => null);
  return response.ok && (data?.code === 0 || data?.code === "0") && data.data ? data.data : null;
}

export function runningHubCheck(key) {
  return runningHubGet(key, "/uc/openapi/accountStatus", { apikey: key });
}

async function getBackblazeConfig() {
  const [accountId, accessKeyId, secretAccessKey, bucket, endpoint] = await Promise.all([
    readCredential("r2_account_id"), readCredential("r2_access_key_id"),
    readCredential("r2_secret_access_key"), readCredential("r2_bucket"), readCredential("r2_endpoint")
  ]);
  const parsed = new URL(endpoint);
  if (parsed.protocol !== "https:") throw new Error("storage_endpoint_invalid");
  return { accountId, accessKeyId, secretAccessKey, bucket, endpoint: parsed.origin };
}
function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
function hmac(key, value) { return createHmac("sha256", key).update(value).digest(); }
function awsEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, x => "%" + x.charCodeAt(0).toString(16).toUpperCase());
}

function neonR2PresignedUrl(config, method, objectPath, expires = 900) {
  const host = new URL(config.endpoint).host;
  const region = (host.match(/^s3\.([^.]+)\.backblazeb2\.com$/i) || [])[1] || "us-east-1";
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const scope = dateStamp + "/" + region + "/s3/aws4_request";
  const canonicalUri = "/" + awsEncode(config.bucket) + "/" + String(objectPath).split("/").map(awsEncode).join("/");
  const params = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", config.accessKeyId + "/" + scope],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(Math.max(1, Math.min(604800, Number(expires) || 900)))],
    ["X-Amz-SignedHeaders", "host"]
  ].map(([key, value]) => [awsEncode(key), awsEncode(value)])
   .sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalQuery = params.map(([key, value]) => key + "=" + value).join("&");
  const canonicalHeaders = "host:" + host + "\n";
  const canonicalRequest = String(method).toUpperCase() + "\n" + canonicalUri + "\n" +
    canonicalQuery + "\n" + canonicalHeaders + "\nhost\nUNSIGNED-PAYLOAD";
  const stringToSign = "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + sha256(canonicalRequest);
  const kDate = hmac(Buffer.from("AWS4" + config.secretAccessKey), dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = hmac(kSigning, stringToSign).toString("hex");
  return config.endpoint + canonicalUri + "?" + canonicalQuery + "&X-Amz-Signature=" + signature;
}

function safeMediaExtension(fileName) {
  const raw = String(fileName || "video.mp4").split(".").pop() || "mp4";
  const ext = raw.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
  return ext || "mp4";
}

async function verifyR2Upload(config, objectPath, expectedSize) {
  const url = neonR2PresignedUrl(config, "HEAD", objectPath, 300);
  const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(20000) });
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    const error = new Error(response.status === 404 ? "r2_object_missing" : "r2_upload_verification_failed");
    error.status = response.status === 404 ? 409 : 502;
    throw error;
  }
  const size = Number(response.headers.get("content-length") || 0);
  try { await response.body?.cancel(); } catch {}
  if (!Number.isFinite(size) || size <= 0) throw new Error("r2_uploaded_file_empty");
  if (expectedSize > 0 && size !== expectedSize) throw new Error("r2_size_mismatch");
  return size;
}
async function verifyBackblaze(config) {
  const host = new URL(config.endpoint).host;
  const region = (host.match(/^s3\.([^.]+)\.backblazeb2\.com$/i) || [])[1] || "us-east-1";
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = date.slice(0, 8), uri = "/" + awsEncode(config.bucket), query = "list-type=2&max-keys=1";
  const payload = sha256("");
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const headers = "host:" + host + "\nx-amz-content-sha256:" + payload + "\nx-amz-date:" + date + "\n";
  const canonical = "GET\n" + uri + "\n" + query + "\n" + headers + "\n" + signed + "\n" + payload;
  const scope = day + "/" + region + "/s3/aws4_request";
  const toSign = "AWS4-HMAC-SHA256\n" + date + "\n" + scope + "\n" + sha256(canonical);
  const kDate = hmac(Buffer.from("AWS4" + config.secretAccessKey), day);
  const kRegion = hmac(kDate, region), kService = hmac(kRegion, "s3"), kSigning = hmac(kService, "aws4_request");
  const signature = hmac(kSigning, toSign).toString("hex");
  const authorization = "AWS4-HMAC-SHA256 Credential=" + config.accessKeyId + "/" + scope + ", SignedHeaders=" + signed + ", Signature=" + signature;
  const response = await fetch(config.endpoint + uri + "?" + query, {
    method: "GET",
    headers: { Authorization: authorization, "x-amz-date": date, "x-amz-content-sha256": payload },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error("backblaze_http_" + response.status);
  try { await response.body?.cancel(); } catch {}
  return { bucket: config.bucket, endpoint: config.endpoint, region };
}
async function instagramGraph(path, token, unified = false) {
  const base = unified ? "https://graph.facebook.com/v27.0/" : "https://graph.instagram.com/v26.0/";
  const rawPath = String(path);
  const cleanPath = rawPath.startsWith("/") ? rawPath.slice(1) : rawPath;
  const response = await fetch(base + cleanPath, {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    cache: "no-store", signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error) {
    const code = Number(data?.error?.code || response.status);
    throw new Error(code === 190 ? "meta_token_expired" : "meta_api_" + code);
  }
  return data;
}
async function validateInstagramTokens(db) {
  const targets = [
    { id: "c5f2fdd6-00e8-4ca7-adb8-281aa922ad0a", key: "meta_jujuh", username: "jujuhmartinss" },
    { id: "baab42af-479d-4501-88d6-598be5c4e768", key: "meta_japinhahbr", username: "japinhahbr" }
  ];
  const accounts = [];
  for (const target of targets) {
    try {
      const rows = await db`select id,external_account_id,config from public.platform_accounts where id=${target.id}::uuid and workspace_id=${workspaceId()}::uuid and platform='instagram' limit 1`;
      const account = rows[0];
      if (!account || String(account.config?.username || "").toLowerCase() !== target.username) {
        accounts.push({ account: target.username, valid: false, error: "account_mapping_mismatch" });
        continue;
      }
      const token = await readCredential(target.key);
      const unified = String(account.config?.api_mode || "") === "unified_login";
      const profile = unified
        ? await instagramGraph(String(account.external_account_id) + "?fields=id,username", token, true)
        : await instagramGraph("me?fields=id,user_id,username,account_type", token, false);
      const externalId = String(unified ? profile.id : (profile.user_id || profile.id) || "");
      const username = String(profile.username || "").toLowerCase();
      const accountType = String(profile.account_type || account.config?.account_type || "").toUpperCase();
      if (externalId !== String(account.external_account_id) || username !== target.username) {
        accounts.push({ account: target.username, valid: false, error: "meta_account_identity_mismatch" });
        continue;
      }
      if (!unified && !["BUSINESS", "CREATOR", "MEDIA_CREATOR"].includes(accountType)) {
        accounts.push({ account: target.username, valid: false, error: "instagram_professional_required" });
        continue;
      }
      const quota = await instagramGraph(externalId + "/content_publishing_limit?fields=quota_usage,config", token, unified);
      const row = Array.isArray(quota?.data) ? quota.data[0] : null;
      if (!row || !Number.isFinite(Number(row.quota_usage)) || !Number.isFinite(Number(row.config?.quota_total))) {
        accounts.push({ account: target.username, valid: false, error: "instagram_publish_permission_unverified" });
        continue;
      }
      await db`
        update public.platform_accounts
           set enabled=true,
               config=coalesce(config,'{}'::jsonb)||jsonb_build_object(
                 'status','connected','last_token_verified_at',now(),
                 'token_storage','neon_encrypted_vault','username',${username},'account_type',${accountType}
               ),
               updated_at=now()
         where id=${target.id}::uuid and workspace_id=${workspaceId()}::uuid
      `;
      accounts.push({
        account: target.username, valid: true, enabled: true, account_type: accountType,
        quota_usage: Number(row.quota_usage), quota_total: Number(row.config.quota_total),
        verified_at: new Date().toISOString()
      });
    } catch (error) {
      const message = String(error?.message || error);
      const errorCode = message === "meta_token_expired" ? message :
        message.startsWith("meta_api_") ? message :
        message.startsWith("credential_") ? message : "instagram_validation_failed";
      accounts.push({ account: target.username, valid: false, error: errorCode });
    }
  }
  return { ok: accounts.every(x => x.valid), accounts };
}

function safeIntegrationConfig(raw = {}) {
  return {
    workflowId: String(raw.workflowId || ""),
    videoNodeId: String(raw.videoNodeId || ""),
    videoFieldName: String(raw.videoFieldName || "video"),
    frameNodeId: String(raw.frameNodeId || ""),
    frameFieldName: String(raw.frameFieldName || "image"),
    concurrency: Math.max(1, Math.min(10, Number(raw.concurrency || 1))),
    apiKeyConfigured: raw.apiKeyConfigured === true && raw.keyStorage === "neon_vault",
    reconnectRequired: raw.apiKeyConfigured !== true || raw.keyStorage !== "neon_vault",
    faceSwapEnabled: raw.faceSwapEnabled !== false,
    faceSwapWorkflowId: String(raw.faceSwapWorkflowId || ""),
    faceSwapCharacterNodeId: String(raw.faceSwapCharacterNodeId || ""),
    faceSwapReferenceNodeId: String(raw.faceSwapReferenceNodeId || ""),
    faceSwapOutputNodeId: String(raw.faceSwapOutputNodeId || "")
  };
}

function safePipelineMeta(meta = {}) {
  const out = { ...meta };
  delete out.manual_prompt;
  delete out.reused_inputs;
  delete out.fixed_model;
  if (out.genjutsu_prompt && typeof out.genjutsu_prompt === "object") {
    const p = out.genjutsu_prompt;
    out.genjutsu_prompt = {
      status: p.status || null,
      source: p.source || null,
      usage: p.usage || null,
      retryAt: p.retryAt || null,
      interactionId: p.interactionId || null,
      verifiedProviderFinishReason: p.verifiedProviderFinishReason || null
    };
  }
  return out;
}

function dashboardRange(days = 1) {
  const count = Math.max(1, Math.min(120, Number.parseInt(days, 10) || 1));
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const part = (name) => parts.find((item) => item.type === name)?.value;
  const since = new Date(part("year") + "-" + part("month") + "-" + part("day") + "T03:00:00.000Z");
  since.setUTCDate(since.getUTCDate() - (count - 1));
  return { since: since.toISOString(), sinceDate: since.toISOString().slice(0, 10), until: new Date().toISOString() };
}

async function getInstagramAccount(db, accountId) {
  if (!idPattern.test(String(accountId || ""))) return null;
  const rows = await db`
    select id, external_account_id, account_label, enabled
      from public.platform_accounts
     where id = ${String(accountId)}::uuid and platform = 'instagram'
       and workspace_id = ${workspaceId()}::uuid
     limit 1
  `;
  return rows[0] || null;
}

async function loadQueue(db, url) {
  const from = String(url.searchParams.get("from") || "").trim();
  const compact = url.searchParams.get("compact") === "1";
  let rows;
  if (from && !Number.isNaN(Date.parse(from))) {
    rows = await db`
      select s.id, s.created_at, s.video_id, s.trial_video_id, s.scheduled_at, s.status,
             s.smart_mode, s.smart_strategy, s.smart_strategy_locked, s.platform,
             s.platform_account_id, s.published_at, s.instagram_media_id,
             s.last_error, s.attempt_count, s.instagram_calendar_caption,
             s.instagram_scale_caption,
             jsonb_build_object(
               'id', v.id,
               'file_name', v.file_name,
               'caption', coalesce(s.instagram_calendar_caption, s.instagram_scale_caption, v.caption, ''),
               'storage_path', v.storage_path,
               'storage_provider', v.storage_provider,
               'thumbnail_storage_path', v.thumbnail_storage_path,
               'size_bytes', v.size_bytes,
               'mime_type', v.mime_type,
               'platform', v.platform,
               'duration_seconds', v.duration_seconds,
               'cover_offset_ms', v.cover_offset_ms,
               'cover_strategy', v.cover_strategy
             ) as videos
        from public.schedules s
        left join public.videos v on v.id = s.video_id
       where s.status <> 'cancelled' and s.scheduled_at >= ${new Date(from).toISOString()}
       order by s.scheduled_at asc
       limit 2000
    `;
  } else {
    rows = await db`
      select s.id, s.created_at, s.video_id, s.trial_video_id, s.scheduled_at, s.status,
             s.smart_mode, s.smart_strategy, s.smart_strategy_locked, s.platform,
             s.platform_account_id, s.published_at, s.instagram_media_id,
             s.last_error, s.attempt_count, s.instagram_calendar_caption,
             s.instagram_scale_caption,
             jsonb_build_object(
               'id', v.id,
               'file_name', v.file_name,
               'caption', coalesce(s.instagram_calendar_caption, s.instagram_scale_caption, v.caption, ''),
               'storage_path', v.storage_path,
               'storage_provider', v.storage_provider,
               'thumbnail_storage_path', v.thumbnail_storage_path,
               'size_bytes', v.size_bytes,
               'mime_type', v.mime_type,
               'platform', v.platform,
               'duration_seconds', v.duration_seconds,
               'cover_offset_ms', v.cover_offset_ms,
               'cover_strategy', v.cover_strategy
             ) as videos
        from public.schedules s
        left join public.videos v on v.id = s.video_id
       where s.status <> 'cancelled'
       order by s.scheduled_at asc
       limit 2000
    `;
  }
  const mapped = rows.map((row) => ({
    ...row,
    videos: row.videos?.id ? row.videos : null,
    pretrial: null,
    calendar_metrics: null
  }));
  if (compact) {
    return mapped.map((row) => ({
      id: row.id,
      created_at: row.created_at,
      video_id: row.video_id,
      trial_video_id: row.trial_video_id,
      scheduled_at: row.scheduled_at,
      status: row.status,
      smart_mode: row.smart_mode,
      smart_strategy: row.smart_strategy,
      smart_strategy_locked: row.smart_strategy_locked,
      platform: row.platform,
      platform_account_id: row.platform_account_id,
      published_at: row.published_at,
      videos: row.videos ? { id: row.videos.id, file_name: row.videos.file_name } : null
    }));
  }
  return mapped;
}

async function loadAccounts(db) {
  const workspace = workspaceId();
  return db`
    select id, platform, external_account_id, account_label, enabled, created_at, updated_at,
           jsonb_build_object(
             'status', config->>'status',
             'api_mode', config->>'api_mode',
             'account_type', config->>'account_type',
             'username', config->>'username',
             'instagram_user_id', config->>'instagram_user_id',
             'profile_picture_url', config->>'profile_picture_url',
             'calendar_policy', coalesce(config->'calendar_policy', 'null'::jsonb)
           ) as config
      from public.platform_accounts
     where platform = 'instagram'
       and workspace_id = ${workspace}::uuid
     order by created_at asc
  `;
}

async function loadWorker(db, workerName) {
  const rows = await db`
    select worker_name, last_heartbeat, last_success_at, last_error, last_jobs, updated_at
      from public.worker_runtime
     where worker_name = ${workerName}
     limit 1
  `;
  const worker = rows[0] || null;
  if (!worker) return null;
  return {
    ...worker,
    online: !!worker.last_heartbeat && Date.parse(worker.last_heartbeat) > Date.now() - 180000
  };
}

async function loadProduction(db, userId) {
  const [jobs, integration, worker, waitingImages] = await Promise.all([
    db`
      select id, storage_provider, original_file_name, original_mime_type, original_size_bytes,
             frame_file_name, frame_mime_type, frame_size_bytes, status, progress,
             runninghub_task_id, runninghub_video_file, runninghub_frame_file,
             result_url, result_storage_path, result_video_id, attempt_count, max_attempts,
             started_at, completed_at, last_error, meta, created_at, updated_at,
             credits_used, credits_before, credits_after, runninghub_cost_money,
             runninghub_third_party_cost_money, runninghub_runtime_seconds, hidden_at,
             queue_priority_at
        from public.production_jobs
       where user_id = ${userId}::uuid and hidden_at is null
       order by created_at desc
       limit 100
    `,
    db`select enabled, account_label, config, last_verified_at, updated_at from public.integrations where provider='runninghub' limit 1`,
    loadWorker(db, "production"),
    db`select count(*)::int as n from public.face_swap_jobs where user_id=${userId}::uuid and hidden_at is null and meta->>'pipeline_version'='2' and status in ('waiting','uploading','queued','running')`
  ]);
  const cfg = safeIntegrationConfig(integration[0]?.config || {});
  return {
    jobs: jobs.map((job) => ({
      ...job,
      meta: safePipelineMeta(job.meta || {})
    })),
    imagePipelineQueue: { active: Number(waitingImages[0]?.n || 0) },
    integration: {
      enabled: !!integration[0]?.enabled && cfg.apiKeyConfigured,
      account_label: integration[0]?.account_label || "RunningHub",
      config: {
        workflowId: cfg.workflowId,
        videoNodeId: cfg.videoNodeId,
        videoFieldName: cfg.videoFieldName,
        frameNodeId: cfg.frameNodeId,
        frameFieldName: cfg.frameFieldName,
        concurrency: cfg.concurrency,
        apiKeyConfigured: cfg.apiKeyConfigured,
        reconnectRequired: cfg.reconnectRequired
      }
    },
    worker
  };
}

async function loadFaceSwap(db, userId) {
  const [jobs, integration, worker, activeFace, activeProduction, waitingProduction] = await Promise.all([
    db`
      select id, storage_provider, original_file_name, original_mime_type, original_size_bytes,
             frame_storage_path, frame_file_name, frame_mime_type, frame_size_bytes,
             status, progress, auto_send, runninghub_task_id, runninghub_frame_file,
             result_url, result_storage_path, result_file_name, result_mime_type,
             result_size_bytes, production_job_id, attempt_count, max_attempts,
             started_at, completed_at, last_error, meta, created_at, updated_at,
             credits_before, credits_after, credits_used, runninghub_cost_money,
             runninghub_third_party_cost_money, runninghub_runtime_seconds
        from public.face_swap_jobs
       where user_id = ${userId}::uuid and hidden_at is null
       order by created_at desc
       limit 100
    `,
    db`select enabled, config, last_verified_at, updated_at from public.integrations where provider='runninghub' limit 1`,
    loadWorker(db, "production"),
    db`select count(*)::int as n from public.face_swap_jobs where user_id=${userId}::uuid and status in ('uploading','queued','running') and hidden_at is null`,
    db`select count(*)::int as n from public.production_jobs where user_id=${userId}::uuid and status in ('uploading','queued','running') and hidden_at is null`,
    db`select count(*)::int as n from public.production_jobs where user_id=${userId}::uuid and status in ('waiting','motion_waiting') and hidden_at is null`
  ]);
  const cfg = integration[0]?.config || {};
  const safeCfg = safeIntegrationConfig(cfg);
  const enabled = !!integration[0]?.enabled && safeCfg.apiKeyConfigured;
  return {
    jobs: jobs.map((job) => ({ ...job, meta: safePipelineMeta(job.meta || {}) })),
    runninghub: {
      concurrency: safeCfg.concurrency,
      face_swap_active: Number(activeFace[0]?.n || 0),
      production_active: Number(activeProduction[0]?.n || 0),
      total_active: Number(activeFace[0]?.n || 0) + Number(activeProduction[0]?.n || 0),
      production_waiting: Number(waitingProduction[0]?.n || 0)
    },
    workflow: {
      enabled: enabled && safeCfg.faceSwapEnabled,
      configured: safeCfg.apiKeyConfigured && !!safeCfg.faceSwapWorkflowId &&
        !!safeCfg.faceSwapReferenceNodeId && !!safeCfg.faceSwapOutputNodeId,
      workflow_id: safeCfg.faceSwapWorkflowId,
      character_node_id: safeCfg.faceSwapCharacterNodeId || "23",
      reference_node_id: safeCfg.faceSwapReferenceNodeId || "17",
      output_node_id: safeCfg.faceSwapOutputNodeId || "240",
      fixed_character: true,
      character: null,
      character_presets: {}
    },
    worker
  };
}

async function loadImagePipeline(db, userId, genjutsuOnly) {
  const rows = genjutsuOnly
    ? await db`
      select f.*, p.id as child_id, p.status as child_status, p.progress as child_progress,
             p.result_video_id as child_result_video_id, p.last_error as child_last_error,
             p.runninghub_task_id as child_runninghub_task_id, p.meta as child_meta,
             p.started_at as child_started_at, p.completed_at as child_completed_at,
             p.updated_at as child_updated_at, p.queue_priority_at as child_queue_priority_at,
             p.hidden_at as child_hidden_at
        from public.face_swap_jobs f
        left join public.production_jobs p on p.id=f.production_job_id and p.user_id=f.user_id
       where f.user_id=${userId}::uuid and f.hidden_at is null
         and f.meta->>'pipeline_version'='2'
         and f.meta->'video_workflow'->>'key'='genjutsu'
       order by f.created_at desc limit 100
    `
    : await db`
      select f.*, p.id as child_id, p.status as child_status, p.progress as child_progress,
             p.result_video_id as child_result_video_id, p.last_error as child_last_error,
             p.runninghub_task_id as child_runninghub_task_id, p.meta as child_meta,
             p.started_at as child_started_at, p.completed_at as child_completed_at,
             p.updated_at as child_updated_at, p.queue_priority_at as child_queue_priority_at,
             p.hidden_at as child_hidden_at
        from public.face_swap_jobs f
        left join public.production_jobs p on p.id=f.production_job_id and p.user_id=f.user_id
       where f.user_id=${userId}::uuid and f.hidden_at is null
         and f.meta->>'pipeline_version'='2'
       order by f.created_at desc limit 100
    `;
  return {
    jobs: rows.map((row) => {
      const {
        child_id, child_status, child_progress, child_result_video_id, child_last_error,
        child_runninghub_task_id, child_meta, child_started_at, child_completed_at,
        child_updated_at, child_queue_priority_at, child_hidden_at, ...job
      } = row;
      const meta = safePipelineMeta(job.meta || {});
      let production = null;
      if (child_id) {
        const pm = safePipelineMeta(child_meta || {});
        production = {
          id: child_id, status: child_status, progress: child_progress,
          result_video_id: child_result_video_id, last_error: child_last_error,
          runninghub_task_id: child_runninghub_task_id, meta: pm, hidden_at: child_hidden_at,
          started_at: child_started_at, completed_at: child_completed_at, updated_at: child_updated_at,
          queue_priority_at: child_queue_priority_at, scheduled: !!pm.scheduled,
          schedule_id: pm.schedule_id || null, scheduled_at: pm.scheduled_at || null,
          character_id: pm.character_id || meta.character_id || null
        };
        if (pm.workflow_key === "genjutsu") {
          const prompt = pm.genjutsu_prompt || {};
          const canRetryPrompt = !pm.pipeline_dispatch_intent &&
            (prompt.status !== "generating" || !!prompt.interactionId);
          production.execution_confirmed = !!child_started_at && !!child_runninghub_task_id &&
            String(pm.provider_status_task_id || "") === String(child_runninghub_task_id || "");
          production.genjutsu = {
            display: pm.status_label || null,
            phase: prompt.status || null,
            promptSource: prompt.source === "manual" ? "manual" : prompt.status ? "automatic" : null,
            retryAt: prompt.retryAt || null,
            providerStatus: pm.provider_status || null,
            providerPending: !!pm.provider_task_pending,
            stopRequested: !!child_runninghub_task_id && String(pm.genjutsu_stop_requested_task_id || "") === String(child_runninghub_task_id),
            canRetry: child_status === "failed" && !pm.pipeline_dispatch_uncertain &&
              !child_result_video_id && (child_runninghub_task_id ? pm.provider_status === "FAILED" : canRetryPrompt)
          };
        }
      }
      return {
        ...job,
        meta,
        media: {
          original: !!job.original_storage_path,
          frame: !!job.frame_storage_path,
          reuseOriginal: false,
          reuseFrame: false
        },
        production
      };
    }).filter((j) => !j.hidden_at && !j.production?.hidden_at)
  };
}

async function requireInstagramAccount(db, id) {
  const rows = await db`
    select id, enabled, platform, workspace_id
      from public.platform_accounts
     where id=${id}::uuid and platform='instagram'
     limit 1
  `;
  const account = rows[0];
  if (!account) return { error: "instagram_account_not_found", status: 404 };
  if (account.workspace_id !== workspaceId()) return { error: "instagram_account_workspace_mismatch", status: 403 };
  if (!account.enabled) return { error: "instagram_account_not_connected", status: 409 };
  return { account };
}

async function scheduleProductionResult(db, userId, body) {
  const id = String(body.id || "");
  const scheduledAt = String(body.scheduled_at || "");
  const accountId = String(body.platform_account_id || "");
  if (!idPattern.test(id)) return { status: 400, body: { ok: false, error: "production_job_id_invalid" } };
  if (!accountId || !idPattern.test(accountId)) return { status: 400, body: { ok: false, error: "instagram_account_id_invalid" } };
  if (!scheduledAt || Number.isNaN(Date.parse(scheduledAt))) return { status: 400, body: { ok: false, error: "scheduled_at_invalid" } };
  if (Date.parse(scheduledAt) <= Date.now()) return { status: 400, body: { ok: false, error: "scheduled_at_must_be_future" } };
  const accountCheck = await requireInstagramAccount(db, accountId);
  if (accountCheck.error) return { status: accountCheck.status, body: { ok: false, error: accountCheck.error } };
  const jobs = await db`
    select id, status, result_video_id, meta
      from public.production_jobs
     where id=${id}::uuid and user_id=${userId}::uuid and hidden_at is null
     limit 1
  `;
  const job = jobs[0];
  if (!job) return { status: 404, body: { ok: false, error: "production_job_not_found" } };
  if (job.status !== "ready" || !job.result_video_id) return { status: 409, body: { ok: false, error: "production_job_not_ready" } };
  if (job.meta?.workflow_key === "genjutsu" && job.meta?.workflow_id === "2124648844280733698") {
    const resultRows = await db`
      select public.schedule_genjutsu_result(
        ${id}::uuid, ${userId}::uuid, ${accountId}::uuid,
        ${new Date(scheduledAt).toISOString()}::timestamptz, ${String(body.caption || "")}
      ) as result
    `;
    const result = resultRows[0]?.result || {};
    return { status: Number(result.status || (result.ok ? 200 : 409)), body: result };
  }
  const existing = await db`
    select id, scheduled_at, status from public.schedules
     where video_id=${job.result_video_id}::uuid and status <> 'cancelled'
     order by created_at asc limit 1
  `;
  if (existing[0]) return { status: 409, body: { error: "production_already_scheduled", schedule: existing[0] } };
  await db`
    update public.videos
       set caption=${String(body.caption || "")}, status='scheduled',
           platform='instagram', platform_account_id=${accountId}::uuid
     where id=${job.result_video_id}::uuid
  `;
  const inserted = await db`
    insert into public.schedules(
      video_id, scheduled_at, status, smart_mode, smart_strategy,
      smart_strategy_locked, platform, platform_account_id
    ) values (
      ${job.result_video_id}::uuid, ${new Date(scheduledAt).toISOString()}::timestamptz,
      'scheduled', ${body.smart_mode === "auto" ? "auto" : "manual"},
      ${["stable","tested","test","strong","manual"].includes(body.smart_strategy) ? body.smart_strategy : "manual"},
      ${body.smart_mode !== "auto"}, 'instagram', ${accountId}::uuid
    ) returning *
  `;
  const schedule = inserted[0];
  await db`
    insert into public.job_queue(job_type, platform, platform_account_id, schedule_id, run_at, payload)
    values ('publish_reel','instagram',${accountId}::uuid,${schedule.id}::uuid,
            ${new Date(scheduledAt).toISOString()}::timestamptz,
            jsonb_build_object('schedule_id',${schedule.id}::text,'production_job_id',${id}))
  `;
  await db`
    update public.production_jobs
       set meta=meta || jsonb_build_object(
             'scheduled',true,'schedule_id',${schedule.id}::text,
             'scheduled_at',${new Date(scheduledAt).toISOString()},
             'platform_account_id',${accountId}
           ),
           hidden_at=now(), updated_at=now()
     where id=${id}::uuid and user_id=${userId}::uuid
  `;
  return { status: 200, body: { ok: true, schedule } };
}

async function unscheduleProductionResult(db, userId, body) {
  const id = String(body.id || "");
  if (!idPattern.test(id)) return { status: 400, body: { ok: false, error: "production_job_id_invalid" } };
  const rows = await db`
    select id, status, result_video_id, meta from public.production_jobs
     where id=${id}::uuid and user_id=${userId}::uuid limit 1
  `;
  const job = rows[0];
  if (!job || !job.result_video_id) return { status: 404, body: { ok: false, error: "production_job_not_found" } };
  const scheduleId = String(body.schedule_id || job.meta?.schedule_id || "");
  let schedules = [];
  if (idPattern.test(scheduleId)) {
    schedules = await db`
      select id, video_id, status from public.schedules
       where id=${scheduleId}::uuid and video_id=${job.result_video_id}::uuid limit 1
    `;
  }
  if (!schedules[0]) {
    schedules = await db`
      select id, video_id, status from public.schedules
       where (video_id=${job.result_video_id}::uuid or trial_video_id=${job.result_video_id}::uuid)
         and status <> 'cancelled'
       order by created_at desc limit 1
    `;
  }
  const schedule = schedules[0];
  if (!schedule) {
    await db`update public.videos set status='ready',updated_at=now() where id=${job.result_video_id}::uuid`;
    await db`
      update public.production_jobs set
        meta=meta || '{"scheduled":false,"schedule_id":null,"scheduled_at":null}'::jsonb,
        hidden_at=null,updated_at=now()
       where id=${id}::uuid and user_id=${userId}::uuid
    `;
    return { status: 200, body: { ok: true, already_removed: true } };
  }
  if (["processing","published"].includes(String(schedule.status))) {
    return { status: 409, body: { ok: false, error: "production_schedule_already_publishing" } };
  }
  await db`update public.job_queue set status='cancelled',locked_at=null,locked_by=null,updated_at=now() where schedule_id=${schedule.id}::uuid and status in ('pending','failed')`;
  await db`delete from public.reel_test_publications where linked_schedule_id=${schedule.id}::uuid and status <> 'published'`;
  await db`update public.schedules set status='cancelled',updated_at=now() where id=${schedule.id}::uuid and status <> 'published'`;
  await db`update public.videos set status='ready',updated_at=now() where id=${job.result_video_id}::uuid`;
  await db`
    update public.production_jobs set
      meta=meta || '{"scheduled":false,"schedule_id":null,"scheduled_at":null}'::jsonb,
      hidden_at=null,updated_at=now()
     where id=${id}::uuid and user_id=${userId}::uuid
  `;
  return { status: 200, body: { ok: true, schedule_id: schedule.id } };
}

async function productionMedia(db, url, userId, resource) {
  const id = url.searchParams.get("id") || "";
  if (!idPattern.test(id)) return { status: 400, body: { error: "job_id_invalid" } };
  const kind = url.searchParams.get("kind") || (resource === "image-pipeline-preview" ? "frame" : "result");
  if (!["original", "frame", "result"].includes(kind)) {
    return { status: 400, body: { error: "media_kind_invalid" } };
  }

  const production = resource.startsWith("production-") ||
    (resource === "image-pipeline-result" && url.searchParams.get("workflow") === "genjutsu");
  const columns = [id, userId];
  const readProduction = (values, directGenjutsu = false) => db.query(
    "select original_storage_path, original_mime_type, frame_storage_path, result_storage_path, storage_provider, meta " +
    "from public.production_jobs where id=$1::uuid and user_id=$2::uuid and hidden_at is null" +
    (directGenjutsu ? " and meta->>'workflow_key'='genjutsu' and meta->>'image_pipeline_version'='2'" : ""), values
  );
  const [job] = production
    ? await readProduction(columns, resource === "image-pipeline-result")
    : await db.query(
      "select original_storage_path, original_mime_type, frame_storage_path, result_storage_path, storage_provider, meta, production_job_id " +
      "from public.face_swap_jobs where id=$1::uuid and user_id=$2::uuid and hidden_at is null", columns
    );
  if (!job) return { status: 404, body: { error: "job_not_found" } };

  let asset = job;
  let video = production && kind === "result";
  if (resource === "image-pipeline-result" && job.meta?.source === "face_swap_natural") {
    [asset] = await readProduction([job.production_job_id || id, userId]);
    video = true;
  }
  if (kind === "original") video = asset?.original_mime_type?.startsWith("video/") === true;
  const preparedFrame = resource === "image-pipeline-preview" && kind === "frame"
    ? asset?.meta?.upscale_result?.path || asset?.meta?.face_swap_result?.path : null;
  const path = kind === "original" ? asset?.original_storage_path
    : kind === "frame" ? preparedFrame || asset?.frame_storage_path : asset?.result_storage_path;
  if (typeof path !== "string" || !path.startsWith(userId + "/")) {
    return { status: kind === "result" ? 409 : 404, body: { error: "file_not_available" } };
  }
  const provider = kind === "result" ? asset.meta?.result_storage_provider || asset.storage_provider : asset.storage_provider;
  if (provider !== "r2") return { status: 409, body: { error: "legacy_media_storage_pending" } };

  if (url.searchParams.get("verified") === "1") {
    return { status: 409, body: { error: "verified_input_reuse_not_migrated" } };
  }
  const config = await getBackblazeConfig();
  return { status: 200, body: {
    url: neonR2PresignedUrl(config, "GET", path, 3600),
    type: video ? "video" : "image",
    provider: "r2",
    expires_in: 3600
  } };
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") { res.statusCode = 204; res.end(); return; }
  const session = await neonSession(req);
  if (!session.ok || session.access?.role !== "admin" || session.access?.user_id !== String(process.env.CF_NEON_ADMIN_LEGACY_USER_ID || "")) {
    return json(res, session.status === 403 ? 403 : 401, { ok: false, error: "neon_session_required" });
  }
  const connection = String(process.env.CF_NEON_APP_DATABASE_URL || "").trim();
  if (!connection) return json(res, 503, { ok: false, error: "neon_core_database_not_configured" });
  const db = neon(connection);
  const userId = String(session.access.user_id);
  const url = new URL(req.url || "/", "https://cloudent.invalid");
  const resource = String(url.searchParams.get("resource") || "");
  const action = String(url.searchParams.get("core_action") || "");

  try {
    if (req.method === "GET" && !resource && !action) {
      return json(res, 200, { ok: true, service: "CloudentFlow Neon Core", backend: "neon" });
    }
    if (req.method === "GET" && resource === "storage-backend") {
      try {
        const config = await getBackblazeConfig();
        return json(res, 200, { configured: true, provider: "r2", bucket: config.bucket, endpoint: config.endpoint, verified: false });
      } catch {
        return json(res, 200, { configured: false, provider: "not_configured", bucket: null, endpoint: null, verified: false });
      }
    }
    if (req.method === "POST" && resource === "storage-backend") {
      try {
        const config = await getBackblazeConfig();
        const result = await verifyBackblaze(config);
        return json(res, 200, { configured: true, verified: true, provider: "r2", bucket: result.bucket, endpoint: result.endpoint, region: result.region });
      } catch (error) {
        console.error("cloudent-backblaze-validation", String(error?.message || error).slice(0, 160));
        return json(res, 200, { configured: true, verified: false, provider: "r2", error: "backblaze_validation_failed" });
      }
    }
    if (req.method === "POST" && resource === "instagram-validate") {
      return json(res, 200, await validateInstagramTokens(db));
    }
    if (req.method === "GET" && resource === "queue") {
      return json(res, 200, await loadQueue(db, url));
    }
    if (req.method === "GET" && resource === "media-url") {
      const entity = String(url.searchParams.get("entity") || "video");
      const id = String(url.searchParams.get("id") || "");
      const kind = String(url.searchParams.get("kind") || "video");
      if (!idPattern.test(id)) return json(res, 400, { error: "id_invalid" });
      if (!["video", "trial"].includes(entity)) return json(res, 400, { error: "media_entity_invalid" });
      let rows;
      if (entity === "trial") {
        rows = await db`select id,user_id,storage_path,thumbnail_storage_path,storage_provider
                         from public.reel_test_publications
                        where id=${id}::uuid and user_id=${userId}::uuid limit 1`;
      } else {
        rows = await db`select id,storage_path,thumbnail_storage_path,storage_provider
                         from public.videos where id=${id}::uuid limit 1`;
      }
      const media = rows[0];
      if (!media) return json(res, 404, { error: "media_not_found" });
      const objectPath = kind === "thumbnail"
        ? String(media.thumbnail_storage_path || "")
        : String(media.storage_path || "");
      if (!objectPath) return json(res, 404, { error: "media_file_not_available" });
      if (entity === "video" && !objectPath.startsWith(userId + "/")) {
        return json(res, 403, { error: "media_owner_mismatch" });
      }
      const provider = String(media.storage_provider || "supabase").toLowerCase();
      if (provider !== "r2") {
        return json(res, 503, { error: "legacy_media_storage_pending", provider });
      }
      const config = await getBackblazeConfig();
      const signedUrl = neonR2PresignedUrl(config, "GET", objectPath, 3600);
      return json(res, 200, { url: signedUrl, expires_in: 3600, provider: "r2" });
    }
    if (req.method === "GET" && resource === "platform-accounts") {
      return json(res, 200, await loadAccounts(db));
    }
    if (req.method === "GET" && resource === "production") {
      return json(res, 200, await loadProduction(db, userId));
    }
    if (req.method === "GET" && resource === "runninghub-status") {
      const rows = await db`select enabled, config from public.integrations where provider='runninghub' limit 1`;
      const config = safeIntegrationConfig(rows[0]?.config || {});
      return json(res, 200, {
        enabled: !!rows[0]?.enabled && config.apiKeyConfigured,
        apiKeyConfigured: config.apiKeyConfigured,
        reconnectRequired: config.reconnectRequired,
        activeTasks: 0,
        concurrency: config.concurrency
      });
    }
    if (req.method === "GET" && resource === "instagram-status") {
      const accounts = await db`
        select id, account_label, external_account_id, enabled
          from public.platform_accounts
         where platform = 'instagram' and workspace_id = ${workspaceId()}::uuid
           and lower(account_label) in ('jujuhmartinss','japinhahbr')
         order by account_label
      `;
      return json(res, 200, {
        integration: {
          enabled: accounts.some((account) => account.enabled === true),
          status: accounts.some((account) => account.enabled === true) ? "connected" : "reconnect_required",
          provider: "meta",
          accounts: accounts.map((account) => ({
            id: account.id, account_label: account.account_label,
            external_account_id: account.external_account_id, enabled: !!account.enabled
          }))
        }
      });
    }
    if (req.method === "GET" && resource === "instagram-metrics") {
      const accountId = String(url.searchParams.get("account_id") || "");
      const account = await getInstagramAccount(db, accountId);
      if (!account) return json(res, 404, { ok: false, error: "instagram_account_not_found" });
      const range = dashboardRange(url.searchParams.get("days"));
      const rows = await db`
        select lm.ig_media_id, lm.caption, lm.permalink, lm.thumbnail_url,
               lm.media_type, lm.media_product_type, lm.posted_at, lm.collected_at,
               lm.views, lm.reach, lm.likes, lm.comments, lm.shares, lm.saves, lm.media_url
          from public.latest_instagram_metrics lm
          left join public.instagram_media im on im.id = lm.instagram_media_record_id
         where coalesce(lm.platform_account_id, im.platform_account_id) = ${account.id}::uuid
           and lm.posted_at >= ${range.since}::timestamptz
           and lm.posted_at <= ${range.until}::timestamptz
         order by lm.posted_at desc
         limit 500
      `;
      const collected = await db`
        select max(lm.collected_at) as last_collected_at
          from public.latest_instagram_metrics lm
          left join public.instagram_media im on im.id = lm.instagram_media_record_id
         where coalesce(lm.platform_account_id, im.platform_account_id) = ${account.id}::uuid
      `;
      const views = rows.reduce((sum, row) => sum + Number(row.views || 0), 0);
      const reels = rows.filter((row) => String(row.media_product_type || "").toUpperCase().includes("REEL")).length;
      const stories = rows.filter((row) => String(row.media_product_type || "").toUpperCase().includes("STORY")).length;
      const error = account.enabled ? null : "meta_connection_required";
      return json(res, 200, {
        ok: true,
        account_id: account.id,
        media: rows.map((row) => ({
          id: row.ig_media_id, timestamp: row.posted_at, caption: row.caption,
          permalink: row.permalink, thumbnail_url: row.thumbnail_url,
          media_type: row.media_type, media_product_type: row.media_product_type,
          views: row.views, reach: row.reach, likes: row.likes, comments: row.comments,
          shares: row.shares, saves: row.saves, media_url: row.media_url
        })),
        summary: {
          available: rows.length > 0, views: rows.length ? views : null,
          reels: rows.length ? reels : null, stories: rows.length ? stories : null,
          since: range.since, until: range.until, error
        },
        last_collected_at: collected[0]?.last_collected_at || null,
        error
      });
    }
    if (req.method === "GET" && resource === "instagram-followers-status") {
      const accountId = String(url.searchParams.get("account_id") || "");
      const account = await getInstagramAccount(db, accountId);
      if (!account) return json(res, 404, { ok: false, error: "instagram_account_not_found" });
      const range = dashboardRange(url.searchParams.get("days"));
      const stateRows = await db`
        select followers_count, previous_count, delta_last, last_checked_at, last_change_at
          from public.instagram_follower_state
         where account_id = ${String(account.external_account_id)}
         limit 1
      `;
      const dailyRows = await db`
        select day, first_count, current_count, peak_count, low_count, net_change, updated_at
          from public.instagram_follower_daily
         where account_id = ${String(account.external_account_id)}
           and day >= ${range.sinceDate}::date
         order by day asc
         limit 120
      `;
      const state = stateRows[0] || null;
      return json(res, 200, {
        ok: true, account_id: account.id,
        current: state ? {
          followers_count: Number(state.followers_count),
          previous_count: Number(state.previous_count),
          delta: Number(state.delta_last || 0),
          last_checked_at: state.last_checked_at,
          last_change_at: state.last_change_at
        } : null,
        daily: dailyRows.map((row) => ({
          day: row.day, first_count: Number(row.first_count),
          current_count: Number(row.current_count), peak_count: Number(row.peak_count),
          low_count: Number(row.low_count), net_change: Number(row.net_change || 0),
          updated_at: row.updated_at
        })),
        worker: null,
        error: account.enabled ? null : "meta_connection_required"
      });
    }
    if (["GET", "POST"].includes(req.method) && resource === "runninghub-points") {
      const rows = await db`select enabled, config from public.integrations where provider='runninghub' limit 1`;
      const config = safeIntegrationConfig(rows[0]?.config || {});
      const connected = !!rows[0]?.enabled && config.apiKeyConfigured;
      const message = connected
        ? "A consulta do saldo RunningHub ainda não foi migrada para o Neon."
        : "Chave da API do RunningHub ausente ou integração desconectada no Neon.";
      if (action === "statement" && req.method === "GET") {
        return json(res, 200, { rows: [], count: 0, page: 0, error: message });
      }
      return json(res, 200, {
        balance: { points: null, error: message, fetched_at: null },
        totals: [], modules: [], backend: "neon", configured: connected
      });
    }
    if (req.method === "GET" && resource === "face-swap") {
      return json(res, 200, await loadFaceSwap(db, userId));
    }
    if (req.method === "GET" && resource === "image-pipeline") {
      return json(res, 200, await loadImagePipeline(db, userId, url.searchParams.get("workflow") === "genjutsu"));
    }
    if (req.method === "GET" && resource === "image-pipeline-characters") {
      return json(res, 200, { characters: await neonPhotoCharacters() });
    }
    if (req.method === "GET" && resource === "image-pipeline-genjutsu-models") {
      return json(res, 200, { models: [] });
    }
    if (req.method === "GET" && resource === "image-pipeline-prompt") {
      const id = String(url.searchParams.get("id") || "");
      if (!idPattern.test(id)) return json(res, 400, { error: "job_id_invalid" });
      const rows = await db`
        select f.id, f.production_job_id, f.meta
          from public.face_swap_jobs f
         where f.id=${id}::uuid and f.user_id=${userId}::uuid
           and f.meta->'video_workflow'->>'key'='genjutsu'
         limit 1
      `;
      const job = rows[0];
      if (!job) return json(res, 404, { error: "job_not_found" });
      const productionId = job.production_job_id || job.id;
      const child = await db`
        select meta from public.production_jobs
         where id=${productionId}::uuid and user_id=${userId}::uuid limit 1
      `;
      const prompt = child[0]?.meta?.genjutsu_prompt;
      if (child[0]?.meta?.workflow_key !== "genjutsu" || prompt?.status !== "complete" || !String(prompt.prompt || "").trim()) {
        return json(res, 409, { error: "prompt_unavailable" });
      }
      return json(res, 200, { prompt: prompt.prompt, source: prompt.source === "manual" ? "manual" : "automatic" });
    }
    if (req.method === "GET" && ["image-pipeline-preview", "image-pipeline-result", "face-swap-preview", "production-preview", "production-download"].includes(resource)) {
      const result = await productionMedia(db, url, userId, resource);
      return json(res, result.status, result.body);
    }
    if (["PATCH", "DELETE"].includes(req.method) && action === "schedule") {
      const body = parseBody(req);
      const id = String(body.id || "");
      if (!idPattern.test(id)) return json(res, 400, { error: "schedule_id_invalid" });
      if (body.scheduled_at !== undefined &&
          (typeof body.scheduled_at !== "string" || Number.isNaN(Date.parse(body.scheduled_at)))) {
        return json(res, 400, { error: "scheduled_at_invalid" });
      }
      if (body.status !== undefined && !["scheduled", "queued", "failed"].includes(body.status)) {
        return json(res, 400, { error: "schedule_status_invalid" });
      }
      if ((body.smart_mode !== undefined && !["auto", "manual"].includes(body.smart_mode)) ||
          (body.smart_strategy !== undefined && !["stable", "tested", "test", "strong", "manual"].includes(body.smart_strategy)) ||
          (body.smart_strategy_locked !== undefined && typeof body.smart_strategy_locked !== "boolean") ||
          (body.caption !== undefined && typeof body.caption !== "string")) {
        return json(res, 400, { error: "schedule_fields_invalid" });
      }
      const rows = await db`
        select public.neon_calendar_mutate(
          ${id}::uuid, ${session.access.workspace_id}::uuid,
          ${JSON.stringify(body)}::jsonb, ${req.method === "DELETE"}
        ) as result
      `;
      const result = rows[0]?.result;
      return json(res, result?.status || (result?.ok ? 200 : 500), result || { error: "schedule_mutation_failed" });
    }
    if (req.method === "POST" && action === "production-schedule") {
      const result = await scheduleProductionResult(db, userId, parseBody(req));
      return json(res, result.status, result.body);
    }
    if (req.method === "DELETE" && action === "production-schedule") {
      const result = await unscheduleProductionResult(db, userId, parseBody(req));
      return json(res, result.status, result.body);
    }
    if (req.method === "PATCH" && action === "image-pipeline-priority") {
      const body = parseBody(req);
      const id = String(body.id || "");
      if (!idPattern.test(id) || typeof body.prioritized !== "boolean") return json(res, 400, { error: "priority_invalid" });
      const results = await db`select public.genjutsu_queue_action(${id}::uuid,${userId}::uuid,${body.prioritized ? "prioritize" : "unprioritize"}) as result`;
      return json(res, Number(results[0]?.result?.status || 200), results[0]?.result || { ok: false });
    }
    if (req.method === "DELETE" && action === "image-pipeline-job") {
      const body = parseBody(req), id = String(body.id || "");
      if (!idPattern.test(id)) return json(res, 400, { error: "job_id_invalid" });
      const rows = await db`
        select id, runninghub_task_id, status, meta from public.face_swap_jobs
         where id=${id}::uuid and user_id=${userId}::uuid limit 1
      `;
      if (!rows[0]) return json(res, 404, { error: "job_not_found" });
      if (rows[0].meta?.video_workflow?.key === "genjutsu") {
        if (rows[0].runninghub_task_id && ["waiting","uploading","queued","running"].includes(rows[0].status)) {
          return json(res, 409, { error: "remote_task_requires_runner", user_message: "A tarefa ainda está no RunningHub. Reconecte a integração antes de excluí-la." });
        }
        const resultRows = await db`select public.genjutsu_queue_action(${id}::uuid,${userId}::uuid,'delete') as result`;
        const result = resultRows[0]?.result || {};
        return json(res, Number(result.status || 200), result);
      }
      await db`
        update public.face_swap_jobs set
          hidden_at=coalesce(hidden_at,now()),
          status=case when status='waiting' then 'cancelled' else status end,
          updated_at=now()
        where id=${id}::uuid and user_id=${userId}::uuid
      `;
      return json(res, 200, { ok: true, files_preserved: true });
    }
    if (req.method === "PATCH" && ["image-pipeline-retry","image-pipeline-retry-genjutsu","image-pipeline-stop","image-pipeline-cancel"].includes(action)) {
      return json(res, 503, { error: "worker_not_connected", user_message: "A fila está no Neon, mas o worker ainda não tem credenciais de armazenamento e RunningHub." });
    }

    if (req.method === "POST" && action === "upload-ticket") {
      const body = parseBody(req);
      const scheduledAt = String(body.scheduled_at || "");
      const fileName = String(body.file_name || "video.mp4").slice(0, 255);
      const mimeType = String(body.mime_type || "video/mp4").slice(0, 120);
      const sizeBytes = Math.max(0, Number(body.size_bytes || 0));
      const platform = String(body.platform || "instagram").toLowerCase();
      const accountId = String(body.platform_account_id || "");
      if (platform !== "instagram") return json(res, 400, { error: "instagram_only" });
      if (!scheduledAt || Number.isNaN(Date.parse(scheduledAt))) return json(res, 400, { error: "scheduled_at_invalid" });
      if (Date.parse(scheduledAt) <= Date.now()) return json(res, 400, { error: "scheduled_at_must_be_future" });
      if (!mimeType.startsWith("video/") || !sizeBytes || sizeBytes > 1024 * 1024 * 1024) return json(res, 400, { error: "video_invalid" });
      const allowedAccounts = new Set([
        "c5f2fdd6-00e8-4ca7-adb8-281aa922ad0a",
        "baab42af-479d-4501-88d6-598be5c4e768"
      ]);
      if (!idPattern.test(accountId) || !allowedAccounts.has(accountId)) return json(res, 400, { error: "instagram_account_not_allowed" });
      const accountCheck = await requireInstagramAccount(db, accountId);
      if (accountCheck.error) return json(res, accountCheck.status, { error: accountCheck.error });
      const config = await getBackblazeConfig();
      const day = new Date().toISOString().slice(0, 10);
      const objectPath = userId + "/uploads/" + day + "/" + randomUUID() + "." + safeMediaExtension(fileName);
      const uploadUrl = neonR2PresignedUrl(config, "PUT", objectPath, 900);
      return json(res, 200, {
        ok: true, fallback: false, provider: "r2",
        object_path: objectPath, upload_url: uploadUrl,
        content_type: mimeType, expires_in: 900
      });
    }

    if (req.method === "POST" && action === "upload-complete") {
      const body = parseBody(req);
      const objectPath = String(body.object_path || "");
      const scheduledAt = String(body.scheduled_at || "");
      const caption = String(body.caption || "").slice(0, 2200);
      const smartMode = String(body.smart_mode || "manual") === "auto" ? "auto" : "manual";
      const rawStrategy = String(body.smart_strategy || (smartMode === "auto" ? "tested" : "manual"));
      const smartStrategy = ["stable", "tested", "test", "strong", "manual"].includes(rawStrategy)
        ? rawStrategy : (smartMode === "auto" ? "tested" : "manual");
      const platform = String(body.platform || "instagram").toLowerCase();
      const accountId = String(body.platform_account_id || "");
      const fileName = String(body.file_name || "video.mp4").slice(0, 255);
      const mimeType = String(body.mime_type || "video/mp4").slice(0, 120);
      const declaredSize = Math.max(0, Number(body.size_bytes || 0));
      if (platform !== "instagram") return json(res, 400, { error: "instagram_only" });
      if (!objectPath.startsWith(userId + "/uploads/") || objectPath.includes("..")) return json(res, 403, { error: "upload_path_invalid" });
      if (!scheduledAt || Number.isNaN(Date.parse(scheduledAt))) return json(res, 400, { error: "scheduled_at_invalid" });
      if (Date.parse(scheduledAt) <= Date.now()) return json(res, 400, { error: "scheduled_at_must_be_future" });
      if (!mimeType.startsWith("video/") || !declaredSize || declaredSize > 1024 * 1024 * 1024) return json(res, 400, { error: "video_invalid" });
      const allowedAccounts = new Set([
        "c5f2fdd6-00e8-4ca7-adb8-281aa922ad0a",
        "baab42af-479d-4501-88d6-598be5c4e768"
      ]);
      if (!idPattern.test(accountId) || !allowedAccounts.has(accountId)) return json(res, 400, { error: "instagram_account_not_allowed" });
      const accountCheck = await requireInstagramAccount(db, accountId);
      if (accountCheck.error) return json(res, accountCheck.status, { error: accountCheck.error });
      const config = await getBackblazeConfig();

      const previous = await db`
        select v.*, s.id as schedule_id, s.scheduled_at,
               s.status as schedule_status, s.instagram_calendar_caption,
               s.smart_strategy, s.smart_strategy_locked
          from public.videos v
          join public.schedules s on s.video_id = v.id
         where v.storage_path = ${objectPath}
           and v.platform_account_id = ${accountId}::uuid
         order by s.created_at desc
         limit 1
      `;
      if (previous[0]) {
        return json(res, 200, {
          ok: true,
          already_completed: true,
          video: previous[0],
          schedule: {
            id: previous[0].schedule_id,
            scheduled_at: previous[0].scheduled_at,
            status: previous[0].schedule_status,
            platform_account_id: accountId,
            instagram_calendar_caption: previous[0].instagram_calendar_caption,
            smart_strategy: previous[0].smart_strategy,
            smart_strategy_locked: previous[0].smart_strategy_locked
          }
        });
      }

      let storedSize;
      try {
        storedSize = await verifyR2Upload(config, objectPath, declaredSize);
      } catch (error) {
        return json(res, Number(error?.status || 409), {
          error: String(error?.message || "r2_upload_verification_failed"),
          user_message: "O Backblaze ainda não confirmou o arquivo enviado. Tente novamente."
        });
      }

      const rows = await db`
        select public.neon_calendar_complete_upload(
          ${userId}::uuid, ${session.access.workspace_id}::uuid, ${accountId}::uuid,
          ${objectPath}, ${new Date(scheduledAt).toISOString()}::timestamptz,
          ${fileName}, ${mimeType}, ${storedSize}::bigint, ${caption}, ${smartMode}, ${smartStrategy}
        ) as result
      `;
      const result = rows[0]?.result;
      return json(res, result?.status || (result?.already_completed ? 200 : result?.ok ? 201 : 500),
        result || { error: "schedule_creation_not_confirmed" });
    }


    if (req.method === "POST" && ["image-pipeline-ticket", "image-pipeline-complete", "neon-photo-tick"].includes(action)) {
      const body = parseBody(req);
      if (body.source === "face_swap_photo" || action === "neon-photo-tick") {
        if (!sameAppOrigin(req)) return json(res, 403, { error: "origin_not_allowed" });
        const dependencies = {
          db, storage: getBackblazeConfig, sign: neonR2PresignedUrl, verify: verifyR2Upload, key: runningHubKey
        };
        if (action === "neon-photo-tick") {
          await advancePhoto(dependencies,userId);
          return json(res,200,{ok:true});
        }
        const result = action === "image-pipeline-ticket"
          ? await photoTicket(dependencies,userId,body)
          : await completePhoto(dependencies,userId,String(body.job_id || ""));
        if (action === "image-pipeline-complete" && result.body.ok) {
          await advancePhoto(dependencies,userId).catch(()=>{});
        }
        return json(res,result.status,result.body);
      }
    }
    if (req.method === "POST" && [
      "image-pipeline-ticket","image-pipeline-complete",
      "production-upload-ticket","production-upload","production-upload-complete",
      "face-swap-upload-ticket","face-swap-upload","face-swap-upload-complete"
    ].includes(action)) {
      return json(res, 503, { error: "media_storage_not_configured", user_message: "Reconecte o armazenamento do CloudentFlow para enviar novos arquivos." });
    }
    if (req.method === "PATCH" && ["runninghub-config", "runninghub-test"].includes(action)) {
      if (!sameAppOrigin(req)) return json(res, 403, { error: "origin_not_allowed" });
      if (action === "runninghub-config") {
        const body = parseBody(req);
        const update = {};
        if (body.workflowId !== undefined) {
          const value = String(body.workflowId).trim();
          const id = value.match(/\b\d{10,25}\b/)?.[0];
          if (value && !id) return json(res, 400, { error: "runninghub_workflow_id_invalid" });
          update.workflowId = id || "";
        }
        for (const field of ["videoNodeId", "frameNodeId", "videoFieldName", "frameFieldName"]) {
          if (body[field] === undefined) continue;
          const value = String(body[field]).trim();
          if (!/^[A-Za-z0-9_]{1,64}$/.test(value)) return json(res, 400, { error: "runninghub_node_invalid" });
          update[field] = value;
        }
        if (body.concurrency !== undefined) {
          const number = Number(body.concurrency);
          if (!Number.isInteger(number) || number < 1 || number > 10) return json(res, 400, { error: "runninghub_concurrency_invalid" });
          update.concurrency = number;
        }
        const configured = !!(await runningHubKey());
        update.apiKeyConfigured = configured;
        update.keyStorage = configured ? "neon_vault" : null;
        const enabled = typeof body.enabled === "boolean" ? body.enabled : null;
        await db`
          insert into public.integrations (provider, enabled, config)
          values ('runninghub',coalesce(${enabled},false),${JSON.stringify(update)}::jsonb)
          on conflict (provider) do update set
            enabled=coalesce(${enabled},integrations.enabled),
            config=integrations.config || excluded.config,
            updated_at=now()
        `;
        return json(res, 200, { ok: true });
      }
      const [integration] = await db`select config from public.integrations where provider='runninghub'`;
      const config = integration?.config || {};
      const key = await runningHubKey();
      if (!key) return json(res, 409, { error: "runninghub_api_key_missing" });
      if (!/^\d{10,25}$/.test(config.workflowId || "")) return json(res, 400, { error: "runninghub_workflow_id_invalid" });
      const account = await runningHubCheck(key);
      if (!account) return json(res, 400, { error: "runninghub_api_key_rejected" });
      const workflow = await runningHubGet(key, "/api/openapi/getJsonApiFormat", { apiKey: key, workflowId: config.workflowId });
      if (!workflow) return json(res, 409, { error: "runninghub_workflow_not_accessible" });
      let prompt = workflow.prompt;
      if (typeof prompt === "string") {
        try { prompt = JSON.parse(prompt); }
        catch { return json(res, 409, { error: "runninghub_workflow_not_accessible" }); }
      }
      const describe = (id, field) => ({ id, found: !!prompt?.[id], field, field_found: Object.hasOwn(prompt?.[id]?.inputs || {}, field) });
      const nodes = {
        video: describe(config.videoNodeId || "336", config.videoFieldName || "video"),
        frame: describe(config.frameNodeId || "338", config.frameFieldName || "image")
      };
      const ok = nodes.video.field_found && nodes.frame.field_found;
      if (ok) await db`update public.integrations set last_verified_at=now() where provider='runninghub'`;
      return json(res, ok ? 200 : 409, { ok, workflowId: config.workflowId, nodes, ...(ok ? {} : { error: "runninghub_node_invalid" }) });
    }
    return json(res, 404, { ok: false, error: "neon_core_route_not_found", resource: resource || null, action: action || null });
  } catch (error) {
    console.error("cloudent-core", String(error?.message || error).slice(0, 500));
    return json(res, 500, { ok: false, error: "neon_core_internal_error" });
  }
}




const IG_WORKER_TARGETS = [
  { id:"c5f2fdd6-00e8-4ca7-adb8-281aa922ad0a", credential:"meta_jujuh", username:"jujuhmartinss", externalId:"17841447116455294" },
  { id:"baab42af-479d-4501-88d6-598be5c4e768", credential:"meta_japinhahbr", username:"japinhahbr", externalId:"17841455919963997" }
];
const IG_GRAPH_VERSION = "v26.0";
const IG_WORKER_GRACE_MS = 60 * 60 * 1000;

let githubOidcJwksCache = null;
let githubOidcJwksExpiresAt = 0;

async function verifyGitHubActionsOidc(token) {
  try {
    const parts=String(token||"").split(".");
    if(parts.length!==3)return false;
    const header=JSON.parse(Buffer.from(parts[0],"base64url").toString("utf8"));
    const claims=JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"));
    if(header.alg!=="RS256"||!header.kid)return false;
    const now=Math.floor(Date.now()/1000);
    const audience=Array.isArray(claims.aud)?claims.aud:[claims.aud];
    const expectedWorkflow="mariavilla9982-hue/cloudent_flow/.github/workflows/cloudentflow-instagram-worker.yml@refs/heads/main";
    if(claims.iss!=="https://token.actions.githubusercontent.com"||
       !audience.includes("cloudentflow-instagram-worker")||
       claims.repository!=="mariavilla9982-hue/cloudent_flow"||
       claims.repository_owner!=="mariavilla9982-hue"||
       claims.ref!=="refs/heads/main"||
       claims.workflow_ref!==expectedWorkflow||
       !["schedule","workflow_dispatch"].includes(claims.event_name)||
       !Number.isFinite(Number(claims.exp))||Number(claims.exp)<=now||
       (Number.isFinite(Number(claims.nbf))&&Number(claims.nbf)>now+30)||
       claims.sub!=="repo:mariavilla9982-hue/cloudent_flow:ref:refs/heads/main")return false;
    if(!githubOidcJwksCache||Date.now()>githubOidcJwksExpiresAt) {
      const response=await fetch("https://token.actions.githubusercontent.com/.well-known/jwks",{
        cache:"no-store",signal:AbortSignal.timeout(8000)
      });
      if(!response.ok)return false;
      const body=await response.json();
      if(!Array.isArray(body.keys))return false;
      githubOidcJwksCache=body.keys;
      githubOidcJwksExpiresAt=Date.now()+5*60*1000;
    }
    const jwk=githubOidcJwksCache.find(key=>key.kid===header.kid&&key.kty==="RSA"&&key.use==="sig"&&(!key.alg||key.alg==="RS256"));
    if(!jwk)return false;
    const publicKey=createPublicKey({key:jwk,format:"jwk"});
    return verifySignature("RSA-SHA256",Buffer.from(parts[0]+"."+parts[1]),publicKey,Buffer.from(parts[2],"base64url"));
  } catch { return false; }
}

function igWorkerEqual(a,b) {
  const x=Buffer.from(String(a||"")), y=Buffer.from(String(b||""));
  return x.length>0 && x.length===y.length && timingSafeEqual(x,y);
}
function igWorkerRespond(res,status,body) {
  res.statusCode=status;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("Cache-Control","no-store");
  res.end(JSON.stringify(body));
}
function igWorkerDatabases() {
  const appUrl=String(process.env.CF_NEON_APP_DATABASE_URL||"").trim();
  const credentialUrl=String(process.env.NEON_DATABASE_URL||"").trim();
  const hex=String(process.env.CF_CREDENTIALS_ENCRYPTION_KEY||"").trim();
  if(!appUrl||!credentialUrl||!/^[a-f0-9]{64}$/i.test(hex)) throw new Error("worker_database_config_missing");
  return { app:neon(appUrl), credentials:neon(credentialUrl), key:Buffer.from(hex,"hex") };
}
async function igWorkerCredential(sql,key,name) {
  const rows=await sql.query("select ciphertext,nonce,auth_tag from cloudent_private.api_credentials where credential_key=$1 limit 1",[name]);
  if(!rows[0]) throw new Error("credential_missing:"+name);
  try {
    const decipher=createDecipheriv("aes-256-gcm",key,Buffer.from(rows[0].nonce,"base64"));
    decipher.setAuthTag(Buffer.from(rows[0].auth_tag,"base64"));
    return Buffer.concat([decipher.update(Buffer.from(rows[0].ciphertext,"base64")),decipher.final()]).toString("utf8");
  } catch { throw new Error("credential_decryption_failed:"+name); }
}
async function igWorkerStorageConfig(credentials,key) {
  const values=await Promise.all([
    igWorkerCredential(credentials,key,"r2_access_key_id"),
    igWorkerCredential(credentials,key,"r2_secret_access_key"),
    igWorkerCredential(credentials,key,"r2_bucket"),
    igWorkerCredential(credentials,key,"r2_endpoint")
  ]);
  const endpoint=new URL(values[3]);
  if(endpoint.protocol!=="https:"||!values[0]||!values[1]||!values[2]) throw new Error("backblaze_config_invalid");
  return { accessKeyId:values[0],secretAccessKey:values[1],bucket:values[2],endpoint:endpoint.origin };
}
function igWorkerSha(value) { return createHash("sha256").update(value).digest("hex"); }
function igWorkerHmac(key,value) { return createHmac("sha256",key).update(value).digest(); }
function igWorkerEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
}
function igWorkerRegion(endpoint) {
  return new URL(endpoint).host.match(/^s3\.([^.]+)\.backblazeb2\.com$/i)?.[1]||"us-east-1";
}
async function igWorkerVerifyStorage(config) {
  const host=new URL(config.endpoint).host,region=igWorkerRegion(config.endpoint);
  const date=new Date().toISOString().replace(/[:-]|\.\d{3}/g,""),day=date.slice(0,8);
  const uri="/"+igWorkerEncode(config.bucket),query="list-type=2&max-keys=1",payload=igWorkerSha("");
  const signed="host;x-amz-content-sha256;x-amz-date";
  const headers="host:"+host+"\nx-amz-content-sha256:"+payload+"\nx-amz-date:"+date+"\n";
  const canonical="GET\n"+uri+"\n"+query+"\n"+headers+"\n"+signed+"\n"+payload;
  const scope=day+"/"+region+"/s3/aws4_request";
  const toSign="AWS4-HMAC-SHA256\n"+date+"\n"+scope+"\n"+igWorkerSha(canonical);
  const kd=igWorkerHmac(Buffer.from("AWS4"+config.secretAccessKey),day);
  const kr=igWorkerHmac(kd,region),ks=igWorkerHmac(kr,"s3");
  const signature=igWorkerHmac(igWorkerHmac(ks,"aws4_request"),toSign).toString("hex");
  const authorization="AWS4-HMAC-SHA256 Credential="+config.accessKeyId+"/"+scope+", SignedHeaders="+signed+", Signature="+signature;
  const response=await fetch(config.endpoint+uri+"?"+query,{
    method:"GET",headers:{Authorization:authorization,"x-amz-date":date,"x-amz-content-sha256":payload},
    signal:AbortSignal.timeout(15000)
  });
  try { await response.body?.cancel(); } catch {}
  if(!response.ok) throw new Error("backblaze_http_"+response.status);
  return {ok:true,bucket:config.bucket};
}
function igWorkerPresign(config,objectKey,expires=7200) {
  const host=new URL(config.endpoint).host,region=igWorkerRegion(config.endpoint);
  const date=new Date().toISOString().replace(/[:-]|\.\d{3}/g,""),day=date.slice(0,8);
  const scope=day+"/"+region+"/s3/aws4_request";
  const uri="/"+igWorkerEncode(config.bucket)+"/"+String(objectKey).split("/").map(igWorkerEncode).join("/");
  const params=[
    ["X-Amz-Algorithm","AWS4-HMAC-SHA256"],
    ["X-Amz-Credential",config.accessKeyId+"/"+scope],
    ["X-Amz-Date",date],
    ["X-Amz-Expires",String(expires)],
    ["X-Amz-SignedHeaders","host"]
  ].map(([k,v])=>[igWorkerEncode(k),igWorkerEncode(v)]).sort((a,b)=>a[0].localeCompare(b[0]));
  const query=params.map(([k,v])=>k+"="+v).join("&");
  const canonical="GET\n"+uri+"\n"+query+"\nhost:"+host+"\n\nhost\nUNSIGNED-PAYLOAD";
  const toSign="AWS4-HMAC-SHA256\n"+date+"\n"+scope+"\n"+igWorkerSha(canonical);
  const kd=igWorkerHmac(Buffer.from("AWS4"+config.secretAccessKey),day);
  const kr=igWorkerHmac(kd,region),ks=igWorkerHmac(kr,"s3");
  const signature=igWorkerHmac(igWorkerHmac(ks,"aws4_request"),toSign).toString("hex");
  return config.endpoint+uri+"?"+query+"&X-Amz-Signature="+signature;
}
async function igWorkerGraph(base,path,token,method="GET",params={}) {
  const url=new URL(String(path).replace(/^\/+/,""),base.replace(/\/+$/,"")+"/");
  const form=new URLSearchParams(params);
  if(method==="GET") for(const [k,v] of form.entries()) url.searchParams.set(k,v);
  const response=await fetch(url,{
    method,headers:{Authorization:"Bearer "+token,Accept:"application/json",...(method==="POST"?{"Content-Type":"application/x-www-form-urlencoded"}:{})},
    body:method==="POST"?form:undefined,cache:"no-store",signal:AbortSignal.timeout(20000)
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data?.error) {
    const code=Number(data?.error?.code||response.status);
    const error=new Error(code===190?"meta_token_expired":"meta_api_"+code);
    error.code=code;
    error.metaMessage=String(data?.error?.message||"").slice(0,160);
    throw error;
  }
  return data;
}
export function igWorkerGraphBase(config={}) {
  const mode=String(config?.api_mode||"instagram_login");
  if(mode==="unified_login") return "https://graph.facebook.com/v27.0";
  if(mode==="facebook_login") return "https://graph.facebook.com/"+IG_GRAPH_VERSION;
  return "https://graph.instagram.com/"+IG_GRAPH_VERSION;
}
export function igWorkerProfilePath(config={},target={}) {
  return String(config?.api_mode||"")==="unified_login"
    ?String(target.externalId||"")+"?fields=id,username"
    :"me?fields=id,user_id,username,account_type";
}
export function igWorkerAccountTypeAllowed(config={},accountType="") {
  return String(config?.api_mode||"")==="unified_login" ||
    ["BUSINESS","CREATOR","MEDIA_CREATOR"].includes(String(accountType||"").toUpperCase());
}
async function igWorkerValidateAccounts(app,credentials,key,enable=false) {
  const results=[];
  for(const target of IG_WORKER_TARGETS) {
    try {
      const rows=await app.query(
        "select id,workspace_id,external_account_id,enabled,config from public.platform_accounts where id=$1::uuid and workspace_id=$2::uuid and platform='instagram' limit 1",
        [target.id,workspaceId()]
      );
      const account=rows[0];
      if(!account||String(account.external_account_id)!==target.externalId||
         String(account.config?.username||"").toLowerCase()!==target.username) {
        results.push({account:target.username,valid:false,error:"account_mapping_mismatch"}); continue;
      }
      const token=await igWorkerCredential(credentials,key,target.credential);
      const base=igWorkerGraphBase(account.config);
      const unified=String(account.config?.api_mode||"")==="unified_login";
      const profile=await igWorkerGraph(base,igWorkerProfilePath(account.config,target),token);
      const externalId=String(unified?profile.id:(profile.user_id||profile.id)||"");
      const username=String(profile.username||"").toLowerCase();
      const accountType=String(profile.account_type||account.config?.account_type||"").toUpperCase();
      if(externalId!==target.externalId||username!==target.username) {
        results.push({account:target.username,valid:false,error:"meta_account_identity_mismatch"}); continue;
      }
      if(!igWorkerAccountTypeAllowed(account.config,accountType)) {
        results.push({account:target.username,valid:false,error:"instagram_professional_required"}); continue;
      }
      const quota=await igWorkerGraph(base,target.externalId+"/content_publishing_limit",token,"GET",{fields:"quota_usage,config"});
      const q=Array.isArray(quota?.data)?quota.data[0]:null;
      if(!q||!Number.isFinite(Number(q.quota_usage))||!Number.isFinite(Number(q.config?.quota_total))) {
        results.push({account:target.username,valid:false,error:"instagram_publish_permission_unverified"}); continue;
      }
      if(enable) {
        await app.query(
          "update public.platform_accounts set enabled=true,config=coalesce(config,'{}'::jsonb)||jsonb_build_object('status','connected','token_storage','neon_encrypted_vault','last_token_verified_at',now(),'username',$3,'account_type',$4),updated_at=now() where id=$1::uuid and workspace_id=$2::uuid",
          [target.id,workspaceId(),username,accountType]
        );
      }
      results.push({account:target.username,valid:true,enabled:enable||!!account.enabled,account_type:accountType,quota_usage:Number(q.quota_usage),quota_total:Number(q.config.quota_total)});
    } catch(error) {
      const message=String(error?.message||error);
      results.push({
        account:target.username,valid:false,
        error:message.startsWith("credential_missing:")?"credential_missing":
          message.startsWith("credential_decryption_failed:")?"credential_decryption_failed":
          message==="meta_token_expired"?"meta_token_expired":
          message.startsWith("meta_api_")?message:"instagram_validation_failed"
      });
    }
  }
  return {ok:results.every(x=>x.valid),accounts:results};
}
async function igWorkerQueueEnabled(app) {
  const rows=await app.query("select value from public.app_settings where key='production_queue' limit 1");
  return rows[0]?.value?.enabled===true;
}
async function igWorkerClaim(app,worker) {
  return await app.query(
    "with picked as ("+
      "select q.id from public.job_queue q join public.schedules s on s.id=q.schedule_id join public.platform_accounts pa on pa.id=s.platform_account_id "+
      "where q.job_type='publish_reel' and q.platform='instagram' and q.status in ('pending','failed') and q.run_at<=now() and q.locked_by is null "+
      "and s.platform='instagram' and s.status in ('scheduled','queued','processing') and s.instagram_media_id is null "+
      "and s.scheduled_at<=now() and s.scheduled_at>=now()-($3::text||' milliseconds')::interval "+
      "and pa.enabled=true and pa.id in ($1::uuid,$2::uuid) "+
      "and coalesce(q.attempts,0)<coalesce(q.max_attempts,15) "+
      "and (q.payload->>'publish_started_at' is null or q.payload->>'instagram_media_id' is not null) "+
      "order by q.run_at asc for update of s,q skip locked limit 2"+
    ") update public.job_queue q set status='running',attempts=coalesce(q.attempts,0)+1,locked_at=now(),locked_by=$4,updated_at=now() from picked where q.id=picked.id returning q.id::text",
    [IG_WORKER_TARGETS[0].id,IG_WORKER_TARGETS[1].id,String(IG_WORKER_GRACE_MS),worker]
  );
}
async function igWorkerRelease(app,jobId,scheduleId,payload,message,seconds,status="processing") {
  await app.query(
    "update public.job_queue set status='pending',run_at=now()+($2::text||' seconds')::interval,payload=$3::jsonb,last_error=$4,locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",
    [jobId,String(seconds),JSON.stringify(payload),message||null]
  );
  await app.query("update public.schedules set status=$2,last_error=$3,updated_at=now() where id=$1::uuid and instagram_media_id is null",
    [scheduleId,status,message||null]);
}
async function igWorkerProcessClaim(app,credentials,key,storage,jobId) {
  const rows=await app.query(
    "select q.id as job_id,q.payload,s.id as schedule_id,s.video_id,s.scheduled_at,s.status as schedule_status,s.instagram_media_id as schedule_media_id,s.instagram_calendar_caption,s.instagram_scale_caption,v.storage_provider,v.storage_path,v.media_clean_status,v.caption as video_caption,pa.id as account_id,pa.external_account_id,pa.config as account_config,pa.enabled as account_enabled "+
    "from public.job_queue q join public.schedules s on s.id=q.schedule_id join public.videos v on v.id=s.video_id join public.platform_accounts pa on pa.id=s.platform_account_id where q.id=$1::uuid limit 1",
    [jobId]
  );
  const job=rows[0];
  if(!job) throw new Error("claimed_job_disappeared");
  const target=IG_WORKER_TARGETS.find(x=>x.id===String(job.account_id));
  if(!target||!job.account_enabled||String(job.external_account_id)!==target.externalId||
     String(job.account_config?.username||"").toLowerCase()!==target.username) throw new Error("instagram_account_unavailable");
  const payload={...(job.payload||{})};
  if(job.schedule_media_id||job.schedule_status==="published") {
    await app.query("update public.job_queue set status='done',locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",[jobId]);
    return {schedule_id:String(job.schedule_id),state:"already_published"};
  }
  if(payload.instagram_media_id) {
    await app.query("update public.schedules set status='published',instagram_media_id=$2,published_at=coalesce(published_at,now()),last_error=null,updated_at=now() where id=$1::uuid",[job.schedule_id,String(payload.instagram_media_id)]);
    await app.query("update public.job_queue set status='done',locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",[jobId]);
    return {schedule_id:String(job.schedule_id),state:"receipt_finalized"};
  }
  if(payload.publish_started_at) {
    await app.query("update public.job_queue set status='failed',last_error='publish_confirmation_required',locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",[jobId]);
    await app.query("update public.schedules set status='failed',last_error='Publicação anterior sem confirmação; repetição bloqueada para evitar duplicação.',updated_at=now() where id=$1::uuid and instagram_media_id is null",[job.schedule_id]);
    return {schedule_id:String(job.schedule_id),state:"confirmation_required"};
  }
  if(String(job.storage_provider||"")!=="r2"||!["ready","skipped"].includes(String(job.media_clean_status||""))) throw new Error("video_storage_or_cleaning_not_ready");
  const token=await igWorkerCredential(credentials,key,target.credential);
  const base=igWorkerGraphBase(job.account_config);
  const caption=String(job.instagram_calendar_caption??job.instagram_scale_caption??job.video_caption??"").slice(0,2200);
  let container=String(payload.container_id||"");
  if(!container) {
    const url=igWorkerPresign(storage,String(job.storage_path),7200);
    const probe=await fetch(url,{headers:{Range:"bytes=0-15"},signal:AbortSignal.timeout(15000)});
    const status=probe.status; try{await probe.body?.cancel()}catch{}
    if(!probe.ok&&status!==206) throw new Error("video_storage_http_"+status);
    const created=await igWorkerGraph(base,target.externalId+"/media",token,"POST",{
      media_type:"REELS",video_url:url,caption,share_to_feed:"false",thumb_offset:"3500"
    });
    container=String(created.id||"");
    if(!container) throw new Error("instagram_container_receipt_missing");
    payload.container_id=container; payload.container_created_at=new Date().toISOString();
    payload.platform_account_id=target.id; payload.share_to_feed=false;
    await igWorkerRelease(app,jobId,job.schedule_id,payload,null,60,"processing");
    return {schedule_id:String(job.schedule_id),state:"container_created"};
  }
  const state=await igWorkerGraph(base,container+"?fields=status_code,status",token);
  const code=String(state.status_code||"");
  if(code==="ERROR"||code==="EXPIRED") {
    delete payload.container_id; delete payload.container_created_at;
    await igWorkerRelease(app,jobId,job.schedule_id,payload,"instagram_container_"+code.toLowerCase(),120,"scheduled");
    return {schedule_id:String(job.schedule_id),state:"container_retry"};
  }
  if(code!=="FINISHED") {
    await igWorkerRelease(app,jobId,job.schedule_id,payload,null,60,"processing");
    return {schedule_id:String(job.schedule_id),state:"container_processing",status_code:code||"IN_PROGRESS"};
  }
  payload.publish_started_at=new Date().toISOString();
  await app.query("update public.job_queue set payload=$2::jsonb,updated_at=now() where id=$1::uuid",[jobId,JSON.stringify(payload)]);
  const published=await igWorkerGraph(base,target.externalId+"/media_publish",token,"POST",{creation_id:container});
  const mediaId=String(published.id||"");
  if(!mediaId) throw new Error("instagram_publish_receipt_missing");
  const finalPayload={...payload,instagram_media_id:mediaId,published_at:new Date().toISOString()};
  const media=await igWorkerGraph(base,mediaId+"?fields=id,media_type,media_product_type,caption,permalink,thumbnail_url,timestamp",token).catch(()=>({}));
  await app.query("update public.schedules set status='published',published_at=now(),instagram_media_id=$2,last_error=null,updated_at=now() where id=$1::uuid and instagram_media_id is null",[job.schedule_id,mediaId]);
  await app.query("update public.videos set status='published',platform='instagram',platform_account_id=$2::uuid,updated_at=now() where id=$1::uuid",[job.video_id,target.id]);
  await app.query("update public.job_queue set status='done',payload=$2::jsonb,locked_at=null,locked_by=null,last_error=null,updated_at=now() where id=$1::uuid",[jobId,JSON.stringify(finalPayload)]);
  const exists=await app.query("select id from public.instagram_media where ig_media_id=$1 limit 1",[mediaId]);
  const fields=[target.id,String(media.media_type||"VIDEO"),String(media.media_product_type||"REELS"),String(media.caption||caption),media.permalink||null,media.thumbnail_url||null,media.timestamp?new Date(media.timestamp).toISOString():new Date().toISOString(),JSON.stringify(media)];
  if(exists[0]) {
    await app.query("update public.instagram_media set platform_account_id=$2::uuid,media_type=$3,media_product_type=$4,caption=$5,permalink=$6,thumbnail_url=$7,posted_at=$8,raw=$9::jsonb,updated_at=now() where ig_media_id=$1",[mediaId,...fields]);
  } else {
    await app.query("insert into public.instagram_media(ig_media_id,platform_account_id,media_type,media_product_type,caption,permalink,thumbnail_url,posted_at,raw,created_at,updated_at) values($1,$2::uuid,$3,$4,$5,$6,$7,$8,$9::jsonb,now(),now())",[mediaId,...fields]);
  }
  return {schedule_id:String(job.schedule_id),state:"published",instagram_media_id:mediaId};
}
export async function runNeonInstagramWorker(req,res) {
  if(req.method!=="GET"&&req.method!=="POST") return igWorkerRespond(res,405,{ok:false,error:"method_not_allowed"});
  const url=new URL(req.url||"/","https://cloudent.invalid");
  const authorization=String(req.headers.authorization||"");
  const bearer=authorization.match(/^Bearer\s+(.+)$/i)?.[1]||"";
  const supplied=String(req.headers["x-cloudent-worker-secret"]||bearer||"");
  const expected=String(process.env.CF_NEON_WORKER_SECRET||"");
  const sharedSecretOk=igWorkerEqual(supplied,expected);
  const githubOidcOk=!sharedSecretOk&&bearer?await verifyGitHubActionsOidc(bearer):false;
  if(!sharedSecretOk&&!githubOidcOk) return igWorkerRespond(res,401,{ok:false,error:"worker_unauthorized"});
  try {
    const {app,credentials,key}=igWorkerDatabases();
    const body=req.body&&typeof req.body==="object"?req.body:{};
    const mode=String(body.mode||url.searchParams.get("mode")||"diagnose");
    if(mode==="diagnose"||mode==="activate") {
      const accounts=await igWorkerValidateAccounts(app,credentials,key,false);
      let storage;
      try { storage=await igWorkerVerifyStorage(await igWorkerStorageConfig(credentials,key)); }
      catch(error) { storage={ok:false,error:String(error?.message||"backblaze_unavailable").split(":")[0]}; }
      const ready=accounts.ok&&storage.ok;
      if(mode==="activate"&&ready) {
        await igWorkerValidateAccounts(app,credentials,key,true);
        await igWorkerActivate(app);
      }
      return igWorkerRespond(res,ready?200:409,{
        ok:ready,mode,accounts:accounts.accounts,storage,
        queue_enabled:await igWorkerQueueEnabled(app)
      });
    }
    if(mode!=="run") return igWorkerRespond(res,400,{ok:false,error:"worker_mode_invalid"});
    if(!(await igWorkerQueueEnabled(app))) return igWorkerRespond(res,200,{ok:true,state:"paused",reason:"production_queue_disabled"});
    const accounts=await igWorkerValidateAccounts(app,credentials,key,true);
    if(!accounts.ok) return igWorkerRespond(res,409,{ok:false,state:"accounts_not_ready",accounts:accounts.accounts});
    const storage=await igWorkerStorageConfig(credentials,key);
    const worker="neon-instagram-"+randomUUID();
    const claims=await igWorkerClaim(app,worker);
    const processed=[];
    for(const claim of claims) {
      try { processed.push(await igWorkerProcessClaim(app,credentials,key,storage,claim.id)); }
      catch(error) {
        const message=String(error?.message||"instagram_publish_failed").slice(0,220);
        const queueRows=await app.query("select schedule_id,attempts,max_attempts from public.job_queue where id=$1::uuid",[claim.id]);
        const qrow=queueRows[0];
        const exhausted=!!qrow&&Number(qrow.attempts||0)>=Number(qrow.max_attempts||15);
        await app.query(
          "update public.job_queue set status=$2,run_at=case when $2='pending' then now()+interval '2 minutes' else run_at end,last_error=$3,locked_at=null,locked_by=null,updated_at=now() where id=$1::uuid",
          [claim.id,exhausted?"failed":"pending",message]
        );
        if(qrow?.schedule_id) await app.query(
          "update public.schedules set status=$2,last_error=$3,updated_at=now() where id=$1::uuid and instagram_media_id is null",
          [qrow.schedule_id,exhausted?"failed":"scheduled",message]
        );
        processed.push({job_id:claim.id,state:exhausted?"attempts_exhausted":"retry_scheduled",error:message});
      }
    }
    return igWorkerRespond(res,200,{ok:true,queue_enabled:true,claimed:claims.length,processed});
  } catch(error) {
    console.error("cloudent-instagram-worker",String(error?.message||error).slice(0,220));
    return igWorkerRespond(res,503,{ok:false,error:"instagram_worker_unavailable"});
  }
}
async function igWorkerActivate(app) {
  await app.query(
    "insert into public.app_settings(key,value,updated_at) values('production_queue',$1::jsonb,now()) on conflict(key) do update set value=coalesce(public.app_settings.value,'{}'::jsonb)||'{\"enabled\":true}'::jsonb,updated_at=now()",
    ['{"enabled":true,"autoSchedule":false,"saveToLibrary":true}']
  );
}
