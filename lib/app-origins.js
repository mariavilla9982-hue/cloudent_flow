const CANONICAL="https://cloudent-flow.vercel.app";
// Verified production domains for the CloudentFlow project.
const ORIGINS=new Set([CANONICAL,"https://cloudentflow-pc.vercel.app"]);
ORIGINS.add("https://cloudent-neon.vercel.app");
const NEON_PREVIEW_ORIGIN=String(process.env.CF_NEON_APP_ORIGIN||"").trim().replace(/\/$/,"");
if(NEON_PREVIEW_ORIGIN)ORIGINS.add(NEON_PREVIEW_ORIGIN);

function normalizedOrigin(value){
  const raw=String(value||"").trim();
  if(!raw)return "";
  try{return new URL(/^https?:\/\//i.test(raw)?raw:"https://"+raw).origin.toLowerCase();}
  catch{return "";}
}
function allowedOrigins(){
  const values=[
    ...ORIGINS,
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL
  ];
  return new Set(values.map(normalizedOrigin).filter(Boolean));
}
function requestHost(req){
  const raw=String(req.headers?.host??req.headers?.["x-forwarded-host"]??"").split(",")[0].trim().toLowerCase();
  return /^[a-z0-9.-]+$/.test(raw)?raw:"";
}

export function appOrigin(req){
  const candidate=normalizedOrigin(requestHost(req));
  return allowedOrigins().has(candidate)?candidate:CANONICAL;
}

export function sameAppOrigin(req){
  const origin=normalizedOrigin(req.headers?.origin);
  const destination=normalizedOrigin(requestHost(req));
  // Exact same-origin plus a CloudentFlow production or Vercel deployment host.
  // VERCEL_URL allows each immutable preview deployment to accept its own login form.
  return !!origin&&origin===destination&&allowedOrigins().has(destination);
}
