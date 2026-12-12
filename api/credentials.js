import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { hasNeonSessionCookie, neonSession } from "../lib/neon-auth.js";

const CREDENTIALS = Object.freeze({
  meta_jujuh: { provider: "instagram_meta", account: "Jujuh" },
  meta_japinhahbr: { provider: "instagram_meta", account: "JapinhahBR" },
  runninghub_api_key: { provider: "runninghub", account: "RunningHub" }
});

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(body));
}
function database() {
  const url = String(process.env.NEON_DATABASE_URL || "").trim();
  const key = String(process.env.CF_CREDENTIALS_ENCRYPTION_KEY || "").trim();
  if (!url || !/^[a-f0-9]{64}$/i.test(key)) throw new Error("credential_store_not_configured");
  return { sql: neon(url), key: Buffer.from(key, "hex") };
}
function encrypt(value, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), nonce: nonce.toString("base64"), auth_tag: cipher.getAuthTag().toString("base64") };
}
function decrypt(row, key) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(row.nonce, "base64"));
  decipher.setAuthTag(Buffer.from(row.auth_tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
function sameOrigin(req) {
  const origin = String(req.headers.origin || "");
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  if (!origin || !host) return false;
  try { return new URL(origin).host.toLowerCase() === host.toLowerCase(); } catch { return false; }
}
async function requireAdmin(req, res) {
  if (!hasNeonSessionCookie(req)) { send(res, 401, { ok: false, error: "login_required" }); return false; }
  try {
    const session = await neonSession(req);
    if (!session.ok || session.access?.role !== "admin") { send(res, 403, { ok: false, error: "admin_only" }); return false; }
    if (session.cookies?.length) res.setHeader("Set-Cookie", session.cookies);
    return true;
  } catch {
    send(res, 503, { ok: false, error: "session_validation_unavailable" });
    return false;
  }
}
export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) return send(res, 405, { ok: false, error: "method_not_allowed" });
  if (!await requireAdmin(req, res)) return;
  if (req.method === "POST" && !sameOrigin(req)) return send(res, 403, { ok: false, error: "origin_not_allowed" });
  try {
    const { sql, key } = database();
    if (req.method === "GET") {
      const rows = await sql`select credential_key, provider, account_label, ciphertext, nonce, auth_tag, updated_at from cloudent_private.api_credentials`;
      const status = {};
      for (const item of Object.keys(CREDENTIALS)) status[item] = { configured: false, valid: false, updated_at: null };
      for (const row of rows) {
        if (!Object.prototype.hasOwnProperty.call(CREDENTIALS, row.credential_key)) continue;
        try {
          const value = decrypt(row, key);
          status[row.credential_key] = { configured: !!value, valid: !!value, updated_at: row.updated_at };
        } catch {
          status[row.credential_key] = { configured: true, valid: false, updated_at: row.updated_at };
        }
      }
      return send(res, 200, { ok: true, backend: "neon", connected: true, credentials: status });
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const credentialKey = String(body.key || "");
    const secret = typeof body.secret === "string" ? body.secret.trim() : "";
    const meta = CREDENTIALS[credentialKey];
    if (!meta) return send(res, 400, { ok: false, error: "invalid_credential_type" });
    if (secret.length < 8 || secret.length > 8192) return send(res, 400, { ok: false, error: "invalid_secret_length" });
    const sealed = encrypt(secret, key);
    await sql`insert into cloudent_private.api_credentials (credential_key, provider, account_label, ciphertext, nonce, auth_tag, updated_at)
      values (${credentialKey}, ${meta.provider}, ${meta.account}, ${sealed.ciphertext}, ${sealed.nonce}, ${sealed.auth_tag}, now())
      on conflict (credential_key) do update set provider=excluded.provider, account_label=excluded.account_label,
      ciphertext=excluded.ciphertext, nonce=excluded.nonce, auth_tag=excluded.auth_tag, updated_at=now()`;
    return send(res, 200, { ok: true, saved: true, key: credentialKey, encrypted: true });
  } catch (error) {
    console.error("cloudent-credential-store", error?.message === "credential_store_not_configured" ? "configuration_missing" : "operation_failed");
    return send(res, 503, { ok: false, error: "credential_store_unavailable" });
  }
}
