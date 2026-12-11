const CANONICAL="https://cloudent-flow.vercel.app";
const PC="https://cloudentflow-pc.vercel.app";
// Exact preview origin for the isolated Neon migration branch only.
const NEON_PREVIEW="https://cloudent-flow-git-migration-neon-sta-7397da-mariavilla9982-6632.vercel.app";
const DEPLOYMENT_PREVIEW="https://cloudent-flow-pvz8l0bdz-mariavilla9982-6632.vercel.app";
const ORIGINS=new Set([CANONICAL,PC,NEON_PREVIEW,DEPLOYMENT_PREVIEW]);

// Vercel also creates immutable deployment URLs for this project. Allow only
// this project's generated preview hosts under the connected owner's account.
// Do not accept arbitrary *.vercel.app or caller-supplied forwarded hostnames.
function normalizeHost(value){
  return String(value||"").trim().toLowerCase().replace(/\\.$/,"");
}
function isAllowedHost(value){
  const host=normalizeHost(value);
  if(!host||/[\\s/@]/.test(host))return false;
  if(ORIGINS.has("https://"+host))return true;
  return /^cloudent-flow-[a-z0-9]{8,12}-mariavilla9982-6632\\.vercel\\.app$/.test(host);
}

export function appOrigin(req){
  const host=normalizeHost(req.headers?.host);
  return isAllowedHost(host)?"https://"+host:CANONICAL;
}

export function sameAppOrigin(req){
  const host=normalizeHost(req.headers?.host);
  if(!isAllowedHost(host))return false;
  const rawOrigin=String(req.headers?.origin||"").trim();
  if(!rawOrigin)return false;
  try{
    const origin=new URL(rawOrigin);
    return origin.protocol==="https:"&&origin.origin==="https://"+host&&origin.host.toLowerCase()===host;
  }catch{
    return false;
  }
}
