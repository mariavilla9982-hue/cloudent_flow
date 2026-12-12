const CANONICAL="https://cloudent-flow.vercel.app";
// Both names are verified production domains of the same Vercel project.
const ORIGINS=new Set([CANONICAL,"https://cloudentflow-pc.vercel.app"]);
const NEON_PREVIEW_ORIGIN=String(process.env.CF_NEON_APP_ORIGIN||"").trim().replace(/\\/$/,"");
if(NEON_PREVIEW_ORIGIN)ORIGINS.add(NEON_PREVIEW_ORIGIN);

export function appOrigin(req){
  const candidate="https://"+String(req.headers?.host||"").toLowerCase();
  return ORIGINS.has(candidate)?candidate:CANONICAL;
}

export function sameAppOrigin(req){
  const origin=String(req.headers?.origin||"");
  const destination="https://"+String(req.headers?.host||"").toLowerCase();
  return ORIGINS.has(destination)&&origin===destination;
}
