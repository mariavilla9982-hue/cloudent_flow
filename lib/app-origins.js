const CANONICAL="https://cloudent-flow.vercel.app";
const PC="https://cloudentflow-pc.vercel.app";
// Exact preview origin for the isolated Neon migration branch only.
const NEON_PREVIEW="https://cloudent-flow-git-migration-neon-sta-7397da-mariavilla9982-6632.vercel.app";
const DEPLOYMENT_PREVIEW="https://cloudent-flow-pvz8l0bdz-mariavilla9982-6632.vercel.app";
const ORIGINS=new Set([CANONICAL,PC,NEON_PREVIEW,DEPLOYMENT_PREVIEW]);

export function appOrigin(req){
  const candidate="https://"+String(req.headers?.host||"").toLowerCase();
  return ORIGINS.has(candidate)?candidate:CANONICAL;
}

export function sameAppOrigin(req){
  const origin=String(req.headers?.origin||"");
  const destination="https://"+String(req.headers?.host||"").toLowerCase();
  return ORIGINS.has(destination)&&origin===destination;
}
