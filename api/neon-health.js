import { neon } from "@neondatabase/serverless";

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  return res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return send(res, 405, { ok: false, error: "method_not_allowed" });
  }

  const connectionString = String(process.env.NEON_DATABASE_URL || "").trim();
  if (!connectionString) return send(res, 503, { ok: false, error: "neon_staging_not_configured" });

  try {
    const sql = neon(connectionString, { fetchOptions: { cache: "no-store" } });
    const rows = await sql`
      select
        current_database() as database,
        current_setting('server_version_num')::int as server_version_num,
        (select count(*)::int from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE') as public_tables,
        (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity) as rls_tables,
        (select count(*)::int from public.platform_accounts where coalesce(is_enabled, false) = true) as enabled_platform_accounts,
        (select count(*)::int from public.integrations where coalesce(is_enabled, false) = true) as enabled_integrations
    `;
    const state = rows[0] || {};
    const safe = {
      ok: Number(state.public_tables) >= 59 &&
          Number(state.rls_tables) === Number(state.public_tables) &&
          Number(state.enabled_platform_accounts) === 0 &&
          Number(state.enabled_integrations) === 0,
      environment: "neon-staging",
      database: state.database,
      postgres_major: Math.floor(Number(state.server_version_num) / 10000),
      public_tables: Number(state.public_tables),
      rls_tables: Number(state.rls_tables),
      enabled_platform_accounts: Number(state.enabled_platform_accounts),
      enabled_integrations: Number(state.enabled_integrations)
    };
    return send(res, safe.ok ? 200 : 503, safe);
  } catch (error) {
    console.error("neon-staging-health", String(error?.message || "database_check_failed").slice(0, 180));
    return send(res, 503, { ok: false, environment: "neon-staging", error: "database_check_failed" });
  }
}
