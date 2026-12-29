import { hasSession as hasNeonSessionCookie,clear } from "./sb-session.js";

export const OWNER_ID = "8ab89cf8-699e-4ae8-833f-1f215f1d4d69";
const OPTIONS = "; Path=/; HttpOnly; Secure; SameSite=Lax";
export const clearOwnerCookies = [...clear,
  "cf_access=" + OPTIONS + "; Max-Age=0",
  "cf_owner_refresh=" + OPTIONS + "; Max-Age=0"
];
export const isOwner = access =>
  access?.ok === true &&
  access.role === "admin" &&
  (access.user_id || access.session?.user?.id) === OWNER_ID;

export function ownerCookies(session) {
  const token = String(session?.access_token || "");
  return token
    ? ["cf_access=" + encodeURIComponent(token) + OPTIONS + "; Max-Age=900", clearOwnerCookies[1]]
    : clearOwnerCookies;
}

export async function verifySession(token, authRecovery, cookieHeader = "") {
  let status = 503, access = null, cookie = null;
  try {
    const headers = { cookie: cookieHeader };
    if (token) headers.authorization = "Bearer " + token;
    await authRecovery(
      { method: "POST", url: "/api/auth-recovery?action=session", headers, body: {} },
      {
        statusCode: 503,
        setHeader(name,value) { if(name==="Set-Cookie")cookie=value; },
        end(raw) {
          status = this.statusCode;
          try { access = JSON.parse(raw); } catch { access = null; }
        }
      }
    );
  } catch {}
  return { status, access, cookie };
}

export async function restoreOwner(req, authRecovery) {
  const cookieHeader = String(req?.headers?.cookie || "");
  if (!hasNeonSessionCookie(req)) {
    if (/(?:^|;\s*)(?:cf_access|cf_owner_refresh)=/i.test(cookieHeader)) {
      return { invalid: true };
    }
    return null;
  }

  const proof = await verifySession("", authRecovery, cookieHeader);
  if (proof.status === 200 && isOwner(proof.access)) {
    const session = proof.access.session || {};
    return {
      access: proof.access,cookie:proof.cookie,
      session: {
        access_token: session.access_token || "",
        expires_at: session.expires_at || Math.floor(Date.now() / 1000) + 900,
        user: { id: proof.access.user_id, email: proof.access.email || "" }
      }
    };
  }
  if (proof.status === 401 || proof.status === 403) return { invalid: true };
  return { unavailable: true };
}
