export default function handler(req, res) {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const authUrl = "https://iubzjfidmxfjvvonusos.supabase.co/auth/v1";
  const databaseConfigured = !!String(process.env.CF_SB_PUBLIC || "").trim();
  const config = {
    backend: "supabase", currentApi: true,
    authUrl,
    coreApiUrl: "/api/auth-recovery?action=core",
    databaseConfigured
  };
  res.statusCode = 200;
  res.end("window.CloudentConfig=Object.freeze(" + JSON.stringify(config) + ");");
}
