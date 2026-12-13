const base = () => String(process.env.NEON_AUTH_BASE_URL || "").trim().replace(/\/$/, "");
const adminId = () => String(process.env.CF_NEON_ADMIN_AUTH_USER_ID || "").trim();
const legacyId = () => String(process.env.CF_NEON_ADMIN_LEGACY_USER_ID || "").trim();
const workspaceId = () => String(process.env.CF_NEON_ADMIN_WORKSPACE_ID || "").trim();

export const hasNeonSessionCookie = (req) =>
  /(?:^|;\s*)(?:(?:__Secure-|__Host-))?[A-Za-z0-9_.-]*session_token=/i.test(String(req?.headers?.cookie || ""));

function parseCookies(setCookies = []) {
  return setCookies.map((value) => String(value).split(";")[0]).filter(Boolean).join("; ");
}

function appCookies(setCookies = [], accessToken = "") {
  const output = [];
  for (const raw of setCookies) {
    const parts = String(raw).split(";");
    const pair = parts.shift();
    if (!pair || !pair.includes("=")) continue;
    const preserved = parts.map((part) => part.trim()).filter((part) => /^(?:max-age|expires)=/i.test(part));
    output.push([pair, ...preserved, "Path=/", "HttpOnly", "Secure", "SameSite=Lax"].join("; "));
  }
  if (accessToken) output.push("cf_access=" + encodeURIComponent(accessToken) + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=900");
  return [...new Set(output)];
}

async function callAuth(path, { method = "GET", body, cookie = "" } = {}) {
  const root = base();
  if (!root) throw new Error("neon_auth_not_configured");
  const headers = { Accept: "application/json" };
  const origin = String(process.env.CF_NEON_APP_ORIGIN || "").trim();
  if (origin) headers.Origin = origin;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(root + "/" + path.replace(/^\//, ""), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(12000)
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: "invalid_auth_response" }; }
  const setCookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : (response.headers.get("set-cookie") ? [response.headers.get("set-cookie")] : []);
  return { ok: response.ok, status: response.status, data, setCookies, jwt: response.headers.get("set-auth-jwt") || "" };
}

function mapAdmin(user) {
  if (!user?.id || user.id !== adminId() || !legacyId() || !workspaceId()) return null;
  return {
    ok: true,
    user_id: legacyId(),
    neon_user_id: user.id,
    email: user.email || "",
    role: "admin",
    workspace_id: workspaceId()
  };
}

async function sessionForCookie(cookie) {
  if (!cookie) return { ok: false, status: 401, error: "invalid_session" };
  const current = await callAuth("get-session", { cookie });
  const user = current.data?.user;
  const access = mapAdmin(user);
  if (!current.ok) {
    const status = current.status === 401 ? 401 : current.status === 403 ? 403 : 503;
    return { ok: false, status, error: status === 401 ? "invalid_session" : status === 403 ? "forbidden" : "auth_unavailable" };
  }
  if (!user || !access) return { ok: false, status: 403, error: "forbidden" };
  const jwt = current.jwt || current.data?.session?.token || current.data?.session?.accessToken || "";
  if (!jwt) return { ok: false, status: 503, error: "token_unavailable" };
  const expiresAt = current.data?.session?.expiresAt || current.data?.session?.expires_at || null;
  const expiry = expiresAt ? new Date(expiresAt) : new Date(Date.now() + 15 * 60 * 1000);
  const session = {
    access_token: jwt,
    expires_at: Math.floor(expiry.getTime() / 1000),
    user: { id: legacyId(), neon_id: user.id, email: user.email || "" }
  };
  return { ok: true, status: 200, access: { ...access, expires_at: expiry.toISOString(), session } };
}

export async function neonLogin(email, password) {
  const signed = await callAuth("sign-in/email", { method: "POST", body: { email, password } });
  if (!signed.ok) {
    const status = signed.status === 401 || signed.status === 400 ? 401 : signed.status;
    return { ok: false, status, error: status === 401 ? "invalid_credentials" : "neon_auth_unavailable", cookies: [] };
  }
  const cookie = parseCookies(signed.setCookies);
  const verified = await sessionForCookie(cookie);
  if (!verified.ok) return { ok: false, status: verified.status, error: verified.error, cookies: appCookies(signed.setCookies) };
  return {
    ok: true,
    status: 200,
    session: verified.access.session,
    access: verified.access,
    cookies: appCookies(signed.setCookies, verified.access.session.access_token)
  };
}

export async function neonSession(req) {
  const cookie = String(req?.headers?.cookie || "");
  const result = await sessionForCookie(cookie);
  if (!result.ok) return result;
  return { ...result, cookies: appCookies([], result.access.session.access_token) };
}

export async function neonLogout(req) {
  const cookie = String(req?.headers?.cookie || "");
  const result = await callAuth("sign-out", { method: "POST", body: {}, cookie });
  return {
    ok: result.ok,
    status: result.ok ? 200 : 503,
    cookies: [...appCookies(result.setCookies), "cf_access=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"]
  };
}

export async function neonRequestPasswordReset(email, redirectTo) {
  const result = await callAuth("request-password-reset", {
    method: "POST",
    body: { email, redirectTo }
  });
  return { ok: result.ok, status: result.status, error: result.ok ? null : "recovery_unavailable" };
}

export async function neonResetPassword(password, token) {
  const result = await callAuth("reset-password", {
    method: "POST",
    body: { newPassword: password, token }
  });
  return { ok: result.ok, status: result.status, error: result.ok ? null : "reset_failed" };
}

function otpResult(result, fallback = "email_action_failed") {
  if (result.ok) return { ok: true, status: 200, error: null };
  const details = result.data || {};
  const code = String(details.code || details.error?.code || details.error || details.message || "").toUpperCase();
  if (result.status === 429 || /TOO_MANY_ATTEMPTS|RATE_LIMIT/.test(code)) {
    return { ok: false, status: 429, error: "too_many_attempts" };
  }
  if ([400, 401, 422].includes(result.status)) {
    return { ok: false, status: result.status, error: "invalid_or_expired_code" };
  }
  if (result.status === 403) {
    return { ok: false, status: 403, error: "email_action_not_allowed" };
  }
  return { ok: false, status: result.status || 503, error: fallback };
}

async function callAdminOtp(path, email, body, fallback) {
  if (!isNeonAdminEmail(email)) return { ok: false, status: 404, error: "not_found" };
  try {
    const result = await callAuth(path, { method: "POST", body });
    return otpResult(result, fallback);
  } catch {
    return { ok: false, status: 503, error: "neon_auth_unavailable" };
  }
}

export function neonSendEmailVerificationOtp(email) {
  return callAdminOtp(
    "email-otp/send-verification-otp",
    email,
    { email: String(email).trim(), type: "email-verification" },
    "verification_email_unavailable"
  );
}

export function neonVerifyEmailOtp(email, otp) {
  return callAdminOtp(
    "email-otp/verify-email",
    email,
    { email: String(email).trim(), otp: String(otp).trim() },
    "verification_failed"
  );
}

export function neonSendPasswordResetOtp(email) {
  return callAdminOtp(
    "email-otp/request-password-reset",
    email,
    { email: String(email).trim() },
    "password_reset_email_unavailable"
  );
}

export function neonResetPasswordOtp(email, otp, password) {
  return callAdminOtp(
    "email-otp/reset-password",
    email,
    { email: String(email).trim(), otp: String(otp).trim(), password },
    "password_reset_failed"
  );
}

export function isNeonAdminEmail(email) {
  const configured = String(process.env.CF_NEON_ADMIN_EMAIL || "").trim().toLowerCase();
  return !!configured && String(email || "").trim().toLowerCase() === configured;
}

export function neonIssuer() {
  return base();
}


export async function neonHealth() {
  try {
    const result = await callAuth("get-session");
    return { ok: !!result.ok, status: result.status };
  } catch {
    return { ok: false, status: 503 };
  }
}
