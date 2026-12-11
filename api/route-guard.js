import { appOrigin } from "../lib/app-origins.js";
const paths=new Set(["/x-studio","/calendar","/production","/face-swap","/settings","/dashboard","/instagram","/extraction","/metrics"]);
export default async function handler(req,res){
  const ORIGIN=appOrigin(req);
  res.setHeader("Cache-Control","no-store");
  const path=String(new URL(req.url,"https://cloudent.invalid").searchParams.get("path")||"");
  if(!paths.has("/"+path)){res.statusCode=404;return res.end();}
  const token=String(req.headers.cookie||"").split(";").map(s=>s.trim()).find(s=>s.startsWith("cf_access="))?.slice(10)||"";
  try{
    let role=null;
    if(token&&token.length<=8192){
      let accessToken=token;
      try{accessToken=decodeURIComponent(token)}catch{}
      const check=await fetch(ORIGIN+"/api/auth-recovery?action=session",{
        method:"POST",
        headers:{Authorization:"Bearer "+accessToken,"Content-Type":"application/json"},
        body:"{}",
        cache:"no-store",
        signal:AbortSignal.timeout(12000)
      });
      const access=await check.json().catch(()=>null);
      if(check.ok&&access?.ok===true)role=access.role||null;
    }
    if(role==="x_user"&&path!=="x-studio"){res.statusCode=302;res.setHeader("Location",ORIGIN+"/x-studio");return res.end();}
    if(!role&&path!=="x-studio"){res.statusCode=302;res.setHeader("Location",ORIGIN+"/");return res.end();}
    const page=await fetch(ORIGIN+"/index.html",{cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(!page.ok)throw new Error("shell_unavailable");
    res.statusCode=200;res.setHeader("Content-Type","text/html; charset=utf-8");return res.end(await page.text());
  }catch{res.statusCode=503;res.end("Acesso temporariamente indisponível. Tente novamente.");}
}
