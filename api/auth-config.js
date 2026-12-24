export default function handler(req, res) {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const neonAuthUrl = String(process.env.NEON_AUTH_BASE_URL || "").trim().replace(/\/$/, "");
  const databaseConfigured = !!String(process.env.CF_NEON_APP_DATABASE_URL || "").trim();
  const config = {
    backend: "neon",
    neonAuthUrl,
    coreApiUrl: "/api/auth-recovery?action=core",
    databaseConfigured
  };
  res.statusCode = 200;
  res.end("window.CloudentConfig=Object.freeze(" + JSON.stringify(config) + ");");
}
