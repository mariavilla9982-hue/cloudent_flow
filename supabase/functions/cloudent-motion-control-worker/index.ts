import {geminiApiKey} from "../_shared/genjutsu-gemini.ts";
import {authorizedGenjutsuTest} from '../_shared/genjutsu-test-authorization.ts';
import {retryNextFailedGenjutsu} from '../_shared/image-pipeline-retry.ts';
import {runGenjutsuPreparation} from '../_shared/genjutsu-preparation.ts';
import {GENJUTSU_CONFIG,isGenjutsuJob,validateGenjutsuWorkflow,prepareGenjutsuStage,genjutsuInputs,genjutsuPromptWait,applyGenjutsuStatus} from '../_shared/genjutsu-stage.ts';
import {MotionCreateError,motionDispatchFailurePatch} from "./motion-dispatch.ts";
import {motionStorageHealth,requireMotionStorage,motionCheckObject,MotionStorageSafetyError,storageRPC} from "./motion-storage-protection.ts";
import {applyMotionProviderStatus} from "./motion-provider-state.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { AwsClient } from "npm:aws4fetch@1.0.20";

const H={"Content-Type":"application/json"};
const out=(x:any,s=200)=>new Response(JSON.stringify(x),{status:s,headers:H});
const MAX_DIRECT=30*1024*1024;
const decoder=new TextDecoder();
const fromB64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));

async function decrypt(cipher:string,iv:string,master:string){
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(master));
  const key=await crypto.subtle.importKey("raw",hash,{name:"AES-GCM"},false,["decrypt"]);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromB64(iv)},key,fromB64(cipher));
  return decoder.decode(plain);
}
// Hardware selection stays outside the immutable workflow graph.
function motionExecutionOptions(job:any,cfg:any){
  if(job?.meta?.workflow_key==="genjutsu"){if(cfg.workflowId!==GENJUTSU_CONFIG.workflowId||cfg.executionInstanceType!=="ultra"||job.runninghub_task_id)throw new Error("Genjutsu: configuração de execução inválida.");return {instanceType:"ultra"};}
  if(job?.meta?.workflow_key!=="motion_control")throw new Error("Motion Control: workflow do job inválido.");
  if(!["plus","ultra"].includes(cfg?.executionInstanceType))throw new Error("Motion Control: configuração de GPU inválida. Execução bloqueada.");
  if(job.runninghub_task_id)throw new Error("Motion Control: tarefa já criada. Nenhuma geração enviada.");
  if(cfg.executionInstanceType==="ultra"&&(cfg.hardwarePolicy!=="motion_default_84gb"||cfg.executionVramGb!==84))throw new Error("Motion Control: política de GPU 84 GB inválida. Execução bloqueada.");
  const grant=job.meta.execution_ultra_once;
  if(grant){
    if(grant.state!=="pending"||grant.job_id!==job.id||grant.workflow_id!==String(cfg.workflowId)||
      !/^[0-9a-f-]{36}$/i.test(String(grant.approval_id||""))||!/^\d+$/.test(String(grant.source_task_id||""))||
      job.runninghub_task_id||Number(job.attempt_count)!==1||Number(job.max_attempts)!==1)
      throw new Error("GPU 84 GB: autorização única ausente, consumida ou incompatível. Nenhuma geração enviada.");
    return {instanceType:"ultra"};
  }
  if(job.meta.execution_instance_type==="ultra"&&cfg.executionInstanceType!=="ultra")throw new Error("GPU 84 GB exige autorização única para este envio.");
  return {instanceType:cfg.executionInstanceType};
}
function cleanBase(v:any){
  const x=String(v||"https://www.runninghub.ai").replace(/\/$/,"");
  return x.startsWith("https://")?x:"https://www.runninghub.ai";
}

async function readMotionProviderCapacity(base:string,apiKey:string){
  const response=await fetch(base+"/openapi/v2/queue/status",{
    headers:{"Authorization":"Bearer "+apiKey},cache:"no-store",signal:AbortSignal.timeout(8000)
  });
  if(!response.ok)throw new Error("Motion Control: não foi possível consultar as vagas da RunningHub.");
  const payload=await response.json(),data=payload?.data;
  const integer=(value:any)=>value!==null&&value!==undefined&&String(value).trim()!==""&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
  if(Number(payload?.code)!==0||!data||!integer(data.concurrentLimit)||Number(data.concurrentLimit)<1||
    !integer(data.runningCount)||!integer(data.queuedCount)||!integer(data.totalCurrentTasks)||
    Number(data.totalCurrentTasks)<Number(data.runningCount)+Number(data.queuedCount))
    throw new Error("Motion Control: resposta de capacidade inválida. Fila preservada.");
  const capacity={concurrent_limit:Number(data.concurrentLimit),running:Number(data.runningCount),queued:Number(data.queuedCount),total:Number(data.totalCurrentTasks),checked_at:new Date().toISOString()};
  return {...capacity,available:Math.max(0,capacity.concurrent_limit-capacity.total)};
}

function s3RegionFromEndpoint(endpoint:string){
  try{const m=new URL(endpoint).hostname.match(/^s3\.([^.]+)\.backblazeb2\.com$/i);return m?.[1]||"auto"}catch{return "auto"}
}
function keyPath(key:string){return String(key||"").split("/").map(encodeURIComponent).join("/")}
async function getObjectConfig(admin:any){
  const {data,error}=await admin.rpc("get_cloudent_r2_config");
  if(error)return null;
  const row=Array.isArray(data)?data[0]:data;
  if(!row?.access_key_id||!row?.secret_access_key||!row?.bucket)return null;
  return {account_id:String(row.account_id||""),access_key_id:String(row.access_key_id),secret_access_key:String(row.secret_access_key),bucket:String(row.bucket),endpoint:String(row.endpoint||("https://"+row.account_id+".r2.cloudflarestorage.com")).replace(/\/$/,"")};
}
async function signed(config:any,method:string,key:string,expires=3600){
  const aws=new AwsClient({service:"s3",region:s3RegionFromEndpoint(config.endpoint),accessKeyId:config.access_key_id,secretAccessKey:config.secret_access_key});
  const req=new Request(config.endpoint+"/"+encodeURIComponent(config.bucket)+"/"+keyPath(key)+"?X-Amz-Expires="+Math.max(1,Math.min(604800,expires)),{method});
  return (await aws.sign(req,{aws:{signQuery:true}})).url.toString();
}
function parseMaybeJson(value:any){
  if(typeof value!=="string")return value;
  try{return JSON.parse(value)}catch{return value}
}
function apiPrompt(payload:any){
  let root=parseMaybeJson(payload?.data??payload);
  // RunningHub getJsonApiFormat commonly wraps the API-format graph in data.prompt as a JSON string.
  if(root&&typeof root==="object"&&root.prompt!==undefined){
    const prompt=parseMaybeJson(root.prompt);
    if(prompt&&typeof prompt==="object")return prompt;
  }
  if(root&&typeof root==="object"&&root.data?.prompt!==undefined){
    const prompt=parseMaybeJson(root.data.prompt);
    if(prompt&&typeof prompt==="object")return prompt;
  }
  return root;
}
function deepNode(root:any,id:string):any{
  if(!root||typeof root!=="object")return null;
  if(root[id]&&typeof root[id]==="object")return root[id];
  for(const key of ["workflow","prompt","data","nodes"]){
    let v=parseMaybeJson(root[key]);
    if(v&&typeof v==="object"){
      if(Array.isArray(v)){
        const found=v.find((x:any)=>String(x?.id??x?.nodeId??"")===String(id));
        if(found)return found;
      }else if(v[id])return v[id];
    }
  }
  return null;
}
function nodeHasField(node:any,field:string){
  if(!node)return false;
  if(node.inputs&&Object.prototype.hasOwnProperty.call(node.inputs,field))return true;
  if(Array.isArray(node.inputs)&&node.inputs.some((x:any)=>String(x?.name||"")===field))return true;
  if(Array.isArray(node.fields)&&node.fields.some((x:any)=>String(x?.fieldName||x?.name||"")===field))return true;
  return false;
}
async function validateWorkflow(base:string,apiKey:string,cfg:any){
  if(String(cfg.workflowId)!=="2110721194974982146"||String(cfg.videoNodeId)!=="275"||String(cfg.videoFieldName)!=="video"||String(cfg.frameNodeId)!=="299"||String(cfg.frameFieldName)!=="image"||String(cfg.outputNodeId)!=="285")throw new Error("Motion Control: workflow ou mapeamento diferente do V7 autorizado. Execução bloqueada.");
  const r=await fetch(base+"/api/openapi/getJsonApiFormat",{method:"POST",headers:{"Authorization":"Bearer "+apiKey,"Content-Type":"application/json"},body:JSON.stringify({apiKey,workflowId:String(cfg.workflowId)})});
  let j:any={};try{j=await r.json()}catch{}
  if(!r.ok||Number(j?.code)!==0)throw new Error(j?.msg||j?.message||("Motion Control workflow não acessível · HTTP "+r.status));
  const format=apiPrompt(j);
  const video=deepNode(format,String(cfg.videoNodeId||"275"));
  const frame=deepNode(format,String(cfg.frameNodeId||"299"));
  if(!video||!nodeHasField(video,String(cfg.videoFieldName||"video")))throw new Error("Motion Control: node #275 / campo video não encontrado no API Format do workflow.");
  if(!frame||!nodeHasField(frame,String(cfg.frameFieldName||"image")))throw new Error("Motion Control: node #299 / campo image não encontrado no API Format do workflow.");
  const output=deepNode(format,"285");
  if(String(video.class_type||video.type||"")!=="VHS_LoadVideo")throw new Error("Motion Control: node #275 não é VHS_LoadVideo.");
  if(String(frame.class_type||frame.type||"")!=="LoadImage")throw new Error("Motion Control: node #299 não é LoadImage.");
  if(!output||String(output.class_type||output.type||"")!=="VHS_VideoCombine")throw new Error("Motion Control: saída #285 VHS_VideoCombine ausente ou inválida.");
  const preview=deepNode(format,"384");
  if(!preview||String(preview.class_type||preview.type||"")!=="SaveVideo")throw new Error("Motion Control: saída #384 SaveVideo ausente ou inválida.");
  return {video_class:"VHS_LoadVideo",frame_class:"LoadImage",output_class:"VHS_VideoCombine",output_node:"285",preview_class:"SaveVideo",preview_node:"384"};
}
async function rhJson(base:string,apiKey:string,path:string,body:any){
  const r=await fetch(base+path,{method:"POST",headers:{"Authorization":"Bearer "+apiKey,"Content-Type":"application/json"},body:JSON.stringify({...body,apiKey})});
  let j:any={};try{j=await r.json()}catch{}
  if(!r.ok)throw new MotionCreateError(j,r.status);
  return j;
}
async function getCredits(base:string,apiKey:string){
  try{const j=await rhJson(base,apiKey,"/uc/openapi/accountStatus",{});const n=Number(j?.data?.remainCoins);return Number(j?.code)===0&&Number.isFinite(n)?n:null}catch{return null}
}
async function prepareInput(admin:any,base:string,apiKey:string,job:any,path:string,name:string,mime:string){
  if(String(job.storage_provider||"supabase")==="r2"){
    const cfg=await getObjectConfig(admin);if(!cfg)throw new Error("Armazenamento R2/B2 não configurado.");
    const expected=path===job.original_storage_path?Number(job.original_size_bytes||0):Number(job.frame_size_bytes||0);
    if(!await motionCheckObject(admin,cfg,path,expected))throw new Error("Arquivo do Motion Control não encontrado.");
    if(!await storageRPC(admin,"motion_storage_record_read",{p_count:1}))throw new MotionStorageSafetyError("Orçamento preventivo de leituras atingido.");
    return await signed(cfg,"GET",path,3600);
  }
  const {data:blob,error}=await admin.storage.from("production").download(path);
  if(error||!blob)throw new Error(error?.message||"Arquivo do Motion Control não encontrado.");
  if(blob.size>MAX_DIRECT){
    const {data:signedUrl,error:signError}=await admin.storage.from("production").createSignedUrl(path,3600);
    if(signError||!signedUrl?.signedUrl)throw new Error(signError?.message||"Falha ao criar URL temporária.");
    return signedUrl.signedUrl;
  }
  const form=new FormData();form.append("apiKey",apiKey);form.append("file",new File([blob],name,{type:mime||blob.type||"application/octet-stream"}));form.append("fileType","input");
  const r=await fetch(base+"/task/openapi/upload",{method:"POST",headers:{"Authorization":"Bearer "+apiKey},body:form});
  let j:any={};try{j=await r.json()}catch{}
  if(!r.ok||Number(j?.code)!==0||!j?.data?.fileName)throw new Error(j?.msg||("Upload RunningHub falhou · HTTP "+r.status));
  return String(j.data.fileName);
}

Deno.serve(async(req:Request)=>{
  const admin=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  const genjutsu=new URL(req.url).searchParams.get("workflow")==="genjutsu";
  const workflowKey=genjutsu?"genjutsu":"motion_control";
  const workerId=(genjutsu?"genjutsu-":"motion-")+crypto.randomUUID();
  try{
    const supplied=String(req.headers.get("x-cloudent-worker-secret")||"");
    const {data:expected,error:secretError}=await admin.rpc("get_cloudent_worker_secret");
    if(secretError)throw secretError;
    if(!supplied||supplied!==String(expected||""))return out({ok:false,error:"unauthorized"},401);
    await admin.from("worker_runtime").upsert({worker_name:workflowKey,last_heartbeat:new Date().toISOString(),updated_at:new Date().toISOString()},{onConflict:"worker_name"});

    const [{data:integration,error:ie},{data:queueSetting},{data:motionSetting},{data:genjutsuQueue,error:gqe},{data:uiSetting,error:uie}]=await Promise.all([
      admin.from("integrations").select("enabled,config").eq("provider","runninghub").maybeSingle(),
      admin.from("app_settings").select("value").eq("key","production_queue").maybeSingle(),
      admin.from("app_settings").select("value").eq("key","motion_control_workflow").maybeSingle(),
      admin.from("app_settings").select("value").eq("key","genjutsu_queue_config").maybeSingle(),
      admin.from("app_settings").select("value").eq("key","genjutsu_ui_cancel").maybeSingle()
    ]);
    if(ie)throw ie;
    if(genjutsu&&(gqe||uie||genjutsuQueue?.value?.paused===true))return out({ok:true,processed:0,cancel_safety_paused:true,message:"GENJUTSU pausado: confirmação de cancelamento pendente."});
    const rh:any=integration?.config||{},cfg:any=genjutsu?GENJUTSU_CONFIG:motionSetting?.value||{};
    let apiKey="";if(rh.apiKeyCipher&&rh.apiKeyIv){try{apiKey=await decrypt(String(rh.apiKeyCipher),String(rh.apiKeyIv),String(expected))}catch{}}
    const base=cleanBase(rh.baseUrl),concurrency=Math.max(1,Math.min(10,Number(rh.concurrency||1)));
    const enabled=integration?.enabled!==false&&queueSetting?.value?.enabled!==false&&cfg.paused!==true;
    const configured=!!(apiKey&&cfg.workflowId&&cfg.videoNodeId&&cfg.frameNodeId);
    if(!enabled||!configured){
      const message=!enabled?"Motion Control pausado":"Configuração do Motion Control pendente";
      await admin.from("worker_runtime").upsert({worker_name:workflowKey,last_heartbeat:new Date().toISOString(),last_success_at:new Date().toISOString(),last_error:configured?null:message,last_jobs:0,updated_at:new Date().toISOString()},{onConflict:"worker_name"});
      return out({ok:true,enabled,configured,processed:0,message});
    }

    if(genjutsu&&new URL(req.url).searchParams.get('phase')==='prepare'){
      try{await retryNextFailedGenjutsu(admin);}
      catch(error){console.error('GENJUTSU: falha ao avaliar retry automático',error instanceof Error?error.name:'database_error');}
      const result=await runGenjutsuPreparation({admin,key:await geminiApiKey(admin),readBlob:async(job:any,path:string)=>{
        if(job.storage_provider!=='r2')throw new Error('Genjutsu exige armazenamento principal.');
        await requireMotionStorage(admin);
        const object=await getObjectConfig(admin);if(!object)throw new Error('Armazenamento principal indisponível.');
        if(!await storageRPC(admin,'motion_storage_record_read',{p_count:1}))throw new MotionStorageSafetyError('Orçamento preventivo de leituras atingido.');
        return fetch(await signed(object,'GET',path,900),{signal:AbortSignal.timeout(30000)});
      }});
      return out(result);
    }
    if(genjutsu)await admin.rpc('wake_genjutsu_queue');
    const storageState=await motionStorageHealth(admin);
    if(!storageState?.allow_primary)return out({ok:true,enabled:true,configured:true,processed:0,storage_paused:true,message:"Fila preservada: aguardando armazenamento."});
    const [{count:productionActive},{count:faceActive}]=await Promise.all([
      admin.from("production_jobs").select("*",{count:"exact",head:true}).in("status",["uploading","queued","running"]),
      admin.from("face_swap_jobs").select("*",{count:"exact",head:true}).in("status",["uploading","queued","running"])
    ]);
    let active=Number(productionActive||0)+Number(faceActive||0);
    if(genjutsu){
      const own=await admin.from("production_jobs").select("id",{count:"exact",head:true}).contains("meta",{workflow_key:"genjutsu"}).in("status",["uploading","queued","running"]);
      if(own.error)throw own.error;
      active=Number(own.count||0);
    }
    // An expired pre-create lease owns a local slot already. Reclaim it even at concurrency=1.
    // The RPC still excludes the same row from capacity and rejects existing task/dispatch intent.
    if(genjutsu&&active>=concurrency){
      const {count:recoverable,error:recoveryError}=await admin.from("production_jobs").select("id",{count:"exact",head:true})
        .eq("status","uploading").contains("meta",{workflow_key:"genjutsu",workflow_id:GENJUTSU_CONFIG.workflowId})
        .is("runninghub_task_id",null).is("result_video_id",null).is("hidden_at",null).is("meta->>pipeline_dispatch_intent",null)
        .lt("locked_at",new Date(Date.now()-10*60*1000).toISOString()).lte("next_attempt_at",new Date().toISOString());
      if(!recoveryError&&Number(recoverable||0)>0)active=Math.max(0,active-1);
    }
    let slots=Math.max(0,concurrency-active);
    if(slots<=0)return out({ok:true,enabled:true,configured:true,processed:0,active,concurrency,message:"Aguardando vaga do RunningHub"});

    const waitingQuery=admin.from("production_jobs").select("*",{count:"exact",head:true});
    const {count:waiting}=await (genjutsu?waitingQuery.in("status",["motion_waiting","uploading"]):waitingQuery.eq("status","motion_waiting")).contains("meta",{workflow_key:workflowKey}).lte("next_attempt_at",new Date().toISOString());
    if(!Number(waiting||0))return out({ok:true,enabled:true,configured:true,processed:0,active,concurrency});

    let authorizedTest=false;
    if(genjutsu){
      const head=await admin.rpc('genjutsu_serial_head');
      if(!head.error&&head.data){const {data:headJob}=await admin.from('production_jobs').select('id,user_id,meta,max_attempts').eq('id',head.data).maybeSingle();authorizedTest=authorizedGenjutsuTest(genjutsuQueue?.value,headJob);}
    }
    if(genjutsu&&!authorizedTest&&uiSetting?.value?.mode==='browser_ui'&&genjutsuQueue?.value?.auto_cancel_enabled!==false){
      let ready=false;
      if(uiSetting.value.enabled===true&&uiSetting.value.cancellation_proven===true){
        try{
          const response=await fetch('https://cloudent-flow.vercel.app/api/runninghub-browser',{
            method:'POST',headers:{'Content-Type':'application/json','x-cloudent-worker-secret':String(expected)},
            body:JSON.stringify({operation:'probe'}),signal:AbortSignal.timeout(45000)
          });
          const result=await response.json();ready=response.ok&&result.ok===true&&result.ready===true&&result.account_id===uiSetting.value.account_id;
        }catch{}
      }
      if(!ready){
        await admin.from('app_settings').upsert({key:'genjutsu_queue_config',value:{...genjutsuQueue?.value,paused:true,paused_at:new Date().toISOString(),pause_reason:'Sessão de cancelamento indisponível ou cancelamento real ainda não comprovado.'},updated_at:new Date().toISOString()},{onConflict:'key'});
        return out({ok:true,processed:0,cancel_safety_paused:true,message:'Nova geração bloqueada: cancelamento indisponível.'});
      }
    }

    // Account capacity includes tasks created outside CloudentFlow. Check before any claim or media read/upload.
    let providerCapacity;
    try{
      providerCapacity=await readMotionProviderCapacity(base,apiKey);
      await admin.from("app_settings").upsert({key:"motion_provider_capacity",value:providerCapacity,updated_at:new Date().toISOString()},{onConflict:"key"});
    }catch{
      return out({ok:true,enabled:true,configured:true,processed:0,active,concurrency,provider_capacity_unknown:true,message:"Não foi possível confirmar vagas da RunningHub. Fila preservada; nova consulta automática."});
    }
    slots=Math.min(slots,providerCapacity.available);
    if(slots<=0)return out({ok:true,enabled:true,configured:true,processed:0,active,concurrency,provider_capacity:providerCapacity,provider_queue_waiting:true,message:"Aguardando vaga da RunningHub; retomada automática."});

    try{
      const info=genjutsu?await validateGenjutsuWorkflow(base,apiKey):await validateWorkflow(base,apiKey,cfg);
      await admin.from("app_settings").upsert({key:genjutsu?"genjutsu_workflow":"motion_control_workflow",value:{...cfg,lastValidatedAt:new Date().toISOString(),lastValidationError:null,lastValidatedNodes:info},updated_at:new Date().toISOString()},{onConflict:"key"});
    }catch(e:any){
      const message=e instanceof Error?e.message:String(e);
      await admin.from("app_settings").upsert({key:genjutsu?"genjutsu_workflow":"motion_control_workflow",value:{...cfg,lastValidationError:message},updated_at:new Date().toISOString()},{onConflict:"key"});
      if(genjutsu)return out({ok:true,enabled:true,configured:true,processed:0,provider_workflow_unknown:true,message:"Validação temporariamente indisponível. Fila preservada."});
      const {data:toFail}=await admin.from("production_jobs").select("id").eq("status","motion_waiting").contains("meta",{workflow_key:workflowKey}).limit(slots);
      const ids=(toFail||[]).map((x:any)=>x.id);
      if(ids.length)await admin.from("production_jobs").update({status:"failed",last_error:message,locked_at:null,locked_by:null,updated_at:new Date().toISOString()}).in("id",ids);
      throw new Error(message);
    }

    const {data:claimed,error:claimError}=await admin.rpc(genjutsu?"claim_genjutsu_job":"claim_motion_control_jobs",{p_worker:workerId,p_limit:genjutsu?1:slots});
    if(claimError)throw claimError;
    let processed=0;
    for(const job of claimed||[]){
      let acceptedTaskId:string|null=null;
      try{
        if(job.runninghub_task_id)continue;
        if(job.meta?.pipeline_dispatch_intent)throw new Error("Criação Motion incerta; reconcilie a tarefa antes de repetir.");
        const executionOptions=motionExecutionOptions(job,cfg);
        const ultra=executionOptions.instanceType==="ultra";
        const ultraOnce=ultra&&!!job.meta?.execution_ultra_once;
        if(genjutsu&&authorizedTest&&!authorizedGenjutsuTest(genjutsuQueue?.value,job))throw new Error("GENJUTSU: autorização do teste expirou ou não corresponde ao vídeo.");
        const hardwareMeta={...(job.meta||{}),execution_instance_type:executionOptions.instanceType,execution_instance_used:executionOptions.instanceType,execution_instance_vram_gb:ultra?84:48,execution_instance_policy:genjutsu?"genjutsu_default_84gb":ultraOnce?"motion_ultra_once":ultra?"motion_default_84gb":"motion_default_48gb",execution_instance_authorized:ultra,workflow_id:String(cfg.workflowId)};
        const {error:hardwareError}=await admin.from("production_jobs").update({
          meta:hardwareMeta,
          updated_at:new Date().toISOString()
        }).eq("id",job.id).eq("locked_by",workerId);
        if(hardwareError)throw hardwareError;
        job.meta=hardwareMeta;
        if(genjutsu){
          if(job.meta?.genjutsu_prompt?.status!=='complete')throw new Error('Prompt ainda não está pronto para envio.');
          const readBlob=async(path:string)=>{
            if(job.storage_provider!=="r2")throw new Error("Genjutsu exige o armazenamento principal para preservar a cota Supabase.");
            const object=await getObjectConfig(admin);if(!object)throw new Error("Armazenamento principal indisponível.");
            await requireMotionStorage(admin);
            if(!await storageRPC(admin,"motion_storage_record_read",{p_count:1}))throw new MotionStorageSafetyError("Orçamento preventivo de leituras atingido.");
            return fetch(await signed(object,"GET",path,900),{signal:AbortSignal.timeout(30000)});
          };
          const ready=await prepareGenjutsuStage({admin,job,workerId,key:await geminiApiKey(admin),readBlob});
          if(!ready){
            await admin.from("production_jobs").update({status:"motion_waiting",attempt_count:Math.max(0,job.attempt_count-1),next_attempt_at:new Date(Date.now()+30000).toISOString(),locked_by:null,locked_at:null,last_error:null,meta:job.meta}).eq("id",job.id).eq("locked_by",workerId);continue;
          }
        }
        const videoInput=await prepareInput(admin,base,apiKey,job,job.original_storage_path,job.original_file_name,job.original_mime_type||"video/mp4");
        await admin.from("production_jobs").update({progress:15,runninghub_video_file:videoInput,updated_at:new Date().toISOString()}).eq("id",job.id);
        const frameInput=await prepareInput(admin,base,apiKey,job,job.frame_storage_path,job.frame_file_name,job.frame_mime_type||"image/jpeg");
        await admin.from("production_jobs").update({progress:25,runninghub_frame_file:frameInput,updated_at:new Date().toISOString()}).eq("id",job.id);
        const creditsBefore=concurrency===1?await getCredits(base,apiKey):null;
        if(Number.isFinite(creditsBefore))await admin.from("production_jobs").update({credits_before:creditsBefore,updated_at:new Date().toISOString()}).eq("id",job.id);
        const {data:existingTask,error:existingError}=await admin.from("production_jobs").select("runninghub_task_id").eq("id",job.id).maybeSingle();
        if(existingError)throw existingError;
        if(existingTask?.runninghub_task_id)continue;
        await requireMotionStorage(admin);
        const requestInputs=genjutsu?await genjutsuInputs(videoInput,frameInput,job):{...executionOptions,workflowId:String(cfg.workflowId),nodeInfoList:[{nodeId:String(cfg.videoNodeId||"275"),fieldName:String(cfg.videoFieldName||"video"),fieldValue:videoInput},{nodeId:String(cfg.frameNodeId||"299"),fieldName:String(cfg.frameFieldName||"image"),fieldValue:frameInput}]};
        if(job.meta?.image_pipeline_version===2||ultra){
          const intent={...(job.meta||{}),...(genjutsu?{genjutsu_dispatch_prompt:{sha256:job.meta.genjutsu_prompt.promptSha256,fingerprint:job.meta.genjutsu_prompt.fingerprint,node_id:'910',field:'value',prepared_at:new Date().toISOString()}}:{}),pipeline_dispatch_intent:crypto.randomUUID(),pipeline_dispatch_uncertain:true};
          const {data:reserved,error}=await admin.from("production_jobs").update({meta:intent}).eq("id",job.id).eq("locked_by",workerId).is("runninghub_task_id",null).select("id");
          if(error||!reserved?.length)throw new Error("Reserva de execução Motion indisponível.");
          job.meta=intent;
        }
        const created=await rhJson(base,apiKey,"/task/openapi/create",{...requestInputs,addMetadata:true});
        if(Number(created?.code)!==0||!created?.data?.taskId)throw new MotionCreateError(created);
        const taskId=String(created.data.taskId);
        acceptedTaskId=taskId;
        if(ultra)job.meta={...job.meta,...(ultraOnce?{execution_ultra_once:{...job.meta.execution_ultra_once,state:"used",task_id:taskId,consumed_at:new Date().toISOString()}}:{}),pipeline_dispatch_uncertain:false};
        console.info(JSON.stringify({event:"motion_create_receipt",job_id:job.id,task_id:taskId,dispatch_intent:job.meta?.pipeline_dispatch_intent||null}));
        const taskStatus=String(created.data.taskStatus||"QUEUED").toUpperCase();
        const {data:attached,error:attachError}=await admin.from("production_jobs").update({status:"queued",progress:38,started_at:null,runninghub_task_id:taskId,locked_at:null,locked_by:null,last_error:null,updated_at:new Date().toISOString(),...(ultra?{meta:job.meta}:{})}).eq("id",job.id).eq("locked_by",workerId).is("runninghub_task_id",null).select("id").maybeSingle();
        if(attachError||!attached)throw attachError||new Error("Não foi possível vincular a tarefa criada.");
        if(job.meta?.image_pipeline_version===2){
          const {data:fresh}=await admin.from("production_jobs").select("meta").eq("id",job.id).single();
          await admin.from("production_jobs").update({meta:{...(fresh?.meta||job.meta),pipeline_dispatch_uncertain:false}}).eq("id",job.id).eq("runninghub_task_id",taskId);
        }
        await (genjutsu?applyGenjutsuStatus:applyMotionProviderStatus)(admin,{...job,runninghub_task_id:taskId},{status:["RUNNING","QUEUED","FAILED"].includes(taskStatus)?taskStatus:"UNKNOWN",source:"create",error:created?.data?.promptTips||null,checkedAt:new Date().toISOString()});
        EdgeRuntime.waitUntil(fetch(Deno.env.get("SUPABASE_URL")+"/functions/v1/cloudent-production-worker",{method:"POST",headers:{"Content-Type":"application/json","x-cloudent-worker-secret":String(expected)},body:"{}",signal:AbortSignal.timeout(15000)}).catch(()=>null));
        processed++;
      }catch(e:any){
        if(genjutsu&&!acceptedTaskId&&!job.runninghub_task_id&&!job.meta?.pipeline_dispatch_intent&&(genjutsuPromptWait(e,job)||e instanceof MotionStorageSafetyError)){
          await admin.from("production_jobs").update({status:"motion_waiting",attempt_count:Math.max(0,job.attempt_count-1),next_attempt_at:job.meta.genjutsu_prompt?.retryAt||new Date(Date.now()+60000).toISOString(),locked_by:null,locked_at:null,last_error:null,meta:job.meta}).eq("id",job.id).eq("locked_by",workerId);continue;
        }
        // An accepted task must never be failed/recreated due to a local persistence/poll error.
        const {data:fresh,error:readError}=await admin.from("production_jobs").select("id,status,runninghub_task_id,meta").eq("id",job.id).maybeSingle();
        if(!readError&&fresh?.runninghub_task_id){
          // Preserve terminal results and the first real RUNNING timestamp.
          if(["queued","running"].includes(fresh.status))await admin.from("production_jobs").update({last_error:null,meta:{...(fresh.meta||{}),pipeline_dispatch_uncertain:false,provider_status_error:"Aguardando nova confirmação do status."},updated_at:new Date().toISOString()}).eq("id",job.id).eq("runninghub_task_id",fresh.runninghub_task_id).in("status",["queued","running"]);
          continue;
        }
        if(e instanceof MotionStorageSafetyError&&!acceptedTaskId&&!job.meta?.pipeline_dispatch_intent){await storageRPC(admin,"release_motion_storage_claim",{p_job_id:job.id,p_worker:workerId});continue;}
        const patch=motionDispatchFailurePatch(job,e,acceptedTaskId);
        const {data:saved,error:saveError}=await admin.from("production_jobs").update(patch).eq("id",job.id).eq("locked_by",workerId).is("runninghub_task_id",null).select("id").maybeSingle();
        if(saveError||!saved)console.error(JSON.stringify({event:"motion_dispatch_persist_error",job_id:job.id,task_id:acceptedTaskId,dispatch_intent:job.meta?.pipeline_dispatch_intent||null}));
        processed++;
      }
    }
    await admin.from("worker_runtime").upsert({worker_name:workflowKey,last_heartbeat:new Date().toISOString(),last_success_at:new Date().toISOString(),last_error:null,last_jobs:processed,updated_at:new Date().toISOString()},{onConflict:"worker_name"});
    if(genjutsu&&processed)await admin.rpc('wake_genjutsu_queue');
    return out({ok:true,enabled:true,configured:true,processed,active,concurrency});
  }catch(e:any){
    const message=e instanceof Error?e.message:String(e);
    try{await admin.from("worker_runtime").upsert({worker_name:workflowKey,last_heartbeat:new Date().toISOString(),last_error:message,updated_at:new Date().toISOString()},{onConflict:"worker_name"})}catch{}
    return out({ok:false,error:message},500);
  }
});
