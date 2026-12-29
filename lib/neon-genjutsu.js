import { VYSSEA, variants, validateVyssea, vysseaInputs } from "./vyssea.js";
import { savedSheets, readSavedSheet } from "./neon-character-sheets.js";
import { graphNodeNames } from "./neon-genjutsu-telemetry.js";
import { genjutsuViewAddress, watchGenjutsuOutput } from "./neon-genjutsu-output.js";
import { isTransientNeonError, retryNeonOperation } from "./neon-db-recovery.js";
import {
  createManualGenjutsuPrompt, GENJUTSU_MODEL, genjutsuExecutionInputs, prepareGenjutsuPrompt
} from "../supabase/functions/_shared/genjutsu-gemini.ts";
import { GENJUTSU_WORKFLOW_ID, validateGenjutsuGraph, validateWorkflowNodes } from "../supabase/functions/_shared/genjutsu-readiness.ts";
import { FIXED_GENJUTSU_MODELS } from "../supabase/functions/_shared/genjutsu-fixed-models.ts";

const RUNNINGHUB = "https://www.runninghub.ai";
const BOUND = 40 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const videos = new Set(["video/mp4","video/webm","video/quicktime"]);
const images = new Set(["image/jpeg","image/png","image/webp"]);
let cachedWorkflow;
let nodeNameCache = {}, nodeNamesFetchedAt = 0, nodeNamesRequest = null;
const GENERIC_FAILURE = "O RunningHub confirmou falha no workflow.";
const workflow = { key:"genjutsu",workflowId:GENJUTSU_WORKFLOW_ID,outputNodeId:"482" };
const motionV7 = { key:"motion_control",workflowId:"2110721194974982146",outputNodeId:"285",previewNodeId:"384" };
const motionV7Nodes = [
  ["275","VHS_LoadVideo","video"], ["299","LoadImage","image"],
  [motionV7.outputNodeId,"VHS_VideoCombine",null], [motionV7.previewNodeId,"SaveVideo",null]
];

async function motionV7Inputs(rh,deps,config,job) {
  const graph = await rh("/api/openapi/getJsonApiFormat",{ workflowId:motionV7.workflowId });
  if (Number(graph?.code) !== 0) throw new Error("motion_v7_workflow_unavailable");
  try {
    validateWorkflowNodes(graph,motionV7Nodes);
  } catch {
    throw new Error("motion_v7_nodes_invalid");
  }
  await Promise.all([
    deps.verify(config,job.original_storage_path,Number(job.original_size_bytes)),
    deps.verify(config,job.frame_storage_path,Number(job.frame_size_bytes))
  ]);
  return {
    workflowId:motionV7.workflowId,instanceType:"ultra",
    nodeInfoList:[
      { nodeId:"275",fieldName:"video",fieldValue:deps.sign(config,"GET",job.original_storage_path,3600) },
      { nodeId:"299",fieldName:"image",fieldValue:deps.sign(config,"GET",job.frame_storage_path,3600) }
    ]
  };
}

const result = (status, body) => ({ status, body });
const bad = (status,error,user_message) => result(status,{ ok:false,error,user_message });

async function runningHub(key, operation, body, fetcher) {
  const response = await fetcher(RUNNINGHUB + operation,{
    method:"POST",headers:{ Authorization:"Bearer " + key,"Content-Type":"application/json" },
    body:JSON.stringify({ ...body,apiKey:key }),redirect:"error",signal:AbortSignal.timeout(15000)
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error("runninghub_unavailable");
  return payload;
}

// A create request is not idempotent: never repeat it on timeout or an unknown response.
const createRejections = new Map([
  [301,"PARAMS_INVALID"], [380,"WORKFLOW_NOT_EXISTS"], [412,"TOKEN_INVALID"],
  [415,"TASK_INSTANCE_MAXED"], [416,"TASK_CREATE_FAILED_BY_NOT_ENOUGH_WALLET"],
  [421,"TASK_QUEUE_MAXED"], [433,"VALIDATE_PROMPT_FAILED"],
  [435,"TASK_USER_EXCLAPI_INSTANCE_NOT_FOUND"], [436,"TASK_USER_EXCLAPI_REQUIRED"],
  [801,"APIKEY_UNSUPPORTED_FREE_USER"], [802,"APIKEY_UNAUTHORIZED"],
  [803,"APIKEY_INVALID_NODE_INFO"], [806,"APIKEY_USER_NOT_FOUND"],
  [809,"APIKEY_FILE_SIZE_EXCEEDED"], [810,"WORKFLOW_NOT_SAVED_OR_NOT_RUNNING"],
  [811,"CORPAPIKEY_INVALID"], [812,"CORPAPIKEY_INSUFFICIENT_FUNDS"],
  [814,"PERSONAL_QUEUE_COUNT_LIMIT"]
]);
// Retain only structural provider diagnostics, never raw prompts, URLs or secrets.
const safeNodeId = v => /^\d{1,10}(?::\d{1,10}){0,3}$/.test(String(v)) ? String(v) : null;
const safeIdentifier = v => typeof v === "string" && /^[A-Za-z][A-Za-z0-9_ .()/-]{0,79}$/.test(v) ? v : null;
const VALIDATION_TYPES = new Set(["prompt_outputs_failed_validation","required_input_missing","value_not_in_list","invalid_input_type","return_type_mismatch","exception_during_validation","custom_validation_failed","invalid_prompt","bad_linked_input","missing_node_type","value_smaller_than_min","value_bigger_than_max","invalid_input","invalid_link","node_not_found"]);
export function validationDiagnostic(payload) {
  const candidates = [payload?.data?.promptTips,payload?.promptTips,payload?.data,payload?.msg,payload?.message];
  const nodes = new Map(), categories = new Set();
  const register = (rawId, rawClass) => {
    const id=safeNodeId(rawId);
    // Restrict structured class types to identifier-like names, never free-form messages.
    const cls=typeof rawClass==="string" && /^[A-Za-z][A-Za-z0-9_ ()-]{0,79}$/.test(rawClass) ? rawClass : null;
    if(!id || (!nodes.has(id) && nodes.size>=30))return;
    nodes.set(id,{...nodes.get(id),id,...(cls?{class_type:cls}:{})});
  };
  const visit = (value,depth=0) => {
    if(depth>8 || value==null)return;
    if(typeof value==="string"){
      const raw=value.slice(0,100000);
      const at=raw.indexOf("{");
      if(at>=0) {try {visit(JSON.parse(raw.slice(at)),depth+1);return;} catch{}}
      for(const t of VALIDATION_TYPES) if(raw.toLowerCase().includes(t)) categories.add(t);
      for(const m of raw.matchAll(/(?:node(?:[ _]?id)?|n[oó]d[eóo]|\bID)\s*[:=]?\s*['"\x60]?\s*#?\s*(\d{1,10}(?::\d{1,10}){0,3})\b/gi)) register(m[1]);
      return;
    }
    if(typeof value!=="object")return;
    if(Array.isArray(value)){for(const entry of value.slice(0,30))visit(entry,depth+1);return;}
    if(VALIDATION_TYPES.has(value.type))categories.add(value.type);
    register(value.node_id??value.nodeId,value.class_type);
    if(value.extra_info)register(value.extra_info.node_id??value.extra_info.nodeId,value.extra_info.class_type);
    if(value.node_errors && typeof value.node_errors==="object"){
      for(const [id,item] of Object.entries(value.node_errors).slice(0,30)){
        if(!safeNodeId(id))continue;
        const errors=Array.isArray(item?.errors)?item.errors.slice(0,10):[];
        const entry={id,class_type:safeIdentifier(item?.class_type),errors:errors.map(e=>({type:VALIDATION_TYPES.has(e?.type)?e.type:"validation_error",field:safeIdentifier(e?.extra_info?.input_name??e?.input_name)}))};
        nodes.set(id,entry);
      }
    }
    for(const name of ["promptTips","error","msg","message","detail","details","extra_info","data"]) if(value[name]!==value)visit(value[name],depth+1);
  };
  for(const candidate of candidates)visit(candidate);
  return {nodes:[...nodes.values()],categories:[...categories]};
}
export function auditGenjutsuGraph(payload) {
  let graph=payload;
  for(let i=0;i<7;i++){
    if(typeof graph==="string"){try{graph=JSON.parse(graph);continue;}catch{return {state:"invalid_graph"}}}
    if(!graph||typeof graph!=="object")return {state:"invalid_graph"};
    if(Object.values(graph).some(n=>typeof n?.class_type==="string"))break;
    graph=graph.prompt??graph.workflow??graph.data;
  }
  if(!graph||typeof graph!=="object"||Array.isArray(graph))return {state:"invalid_graph"};
  const candidates=Object.entries(graph).filter(([id])=>safeNodeId(id));
  const rows=candidates.filter(([,n])=>safeIdentifier(n?.class_type));
  const missingClass=candidates.filter(([,n])=>!safeIdentifier(n?.class_type)).map(([id])=>id);
  if(!rows.length)return {state:"invalid_graph"};
  const ids=new Set(rows.map(([id])=>id)), missing=[], shapes={}, parents={};
  for(const [id,n] of rows){
    const fields={};parents[id]=[];
    for(const [field,value] of Object.entries(n.inputs||{})){
      if(!safeIdentifier(field))continue;
      if(Array.isArray(value)&&value.length===2&&safeNodeId(value[0])&&Number.isInteger(value[1])){
        const source=String(value[0]); fields[field]=[source,value[1]];parents[id].push(source);
        if(!ids.has(source))missing.push({node:id,field,source});
      }else fields[field]=value===null?"null":typeof value==="string"?(value.trim()?"string":"empty"):typeof value==="number"?"number":typeof value;
    }
    shapes[id]={type:n.class_type,fields};
  }
  const seen=new Set();const walk=id=>{if(seen.has(id))return;seen.add(id);for(const p of parents[id]||[])walk(p);};walk("482");
  let mapping=true;try{validateGenjutsuGraph(payload)}catch{mapping=false}
  return {state:"ok",mapping,node_count:rows.length,missing_class_type:missingClass,missing_links:missing,output_ancestors:[...seen],nodes:shapes};
}

// Clean only the known frontend-only entries found without class_type in the
// live GENJUTSU API graph. Never change the saved workflow or executable nodes.
const GENJUTSU_FRONTEND_ONLY = new Set(["913","958","981","1026","1039"]);
export function genjutsuApiWorkflow(payload) {
  if(Number(payload?.code)!==0)throw new Error("genjutsu_workflow_unavailable");
  let graph=payload;
  for(let i=0;i<7;i++){
    if(typeof graph==="string"){try{graph=JSON.parse(graph);continue;}catch{throw new Error("genjutsu_workflow_invalid")}}
    if(!graph||typeof graph!=="object"||Array.isArray(graph))throw new Error("genjutsu_workflow_invalid");
    if(Object.values(graph).some(n=>typeof n?.class_type==="string"))break;
    graph=graph.prompt??graph.workflow??graph.data;
  }
  if(!graph||typeof graph!=="object"||Array.isArray(graph))throw new Error("genjutsu_workflow_invalid");
  const audit=auditGenjutsuGraph(payload);
  if(audit.state!=="ok"||!audit.mapping||audit.missing_links.length||
     !["970","496","910"].every(id=>audit.output_ancestors.includes(id)))throw new Error("genjutsu_workflow_invalid_links");
  const excluded=[], kept={};
  for(const [id,node] of Object.entries(graph)){
    if(!safeNodeId(id))throw new Error("genjutsu_workflow_invalid_entry");
    if(typeof node?.class_type==="string"&&node.class_type.trim()){
      if(!safeIdentifier(node.class_type)||!node.inputs||typeof node.inputs!=="object"||Array.isArray(node.inputs))
        throw new Error("genjutsu_workflow_invalid_node");
      kept[id]=node;
    }else{
      if(!GENJUTSU_FRONTEND_ONLY.has(id))throw new Error("genjutsu_workflow_unknown_missing_node");
      excluded.push(id);
    }
  }
  // Ensure there are no references to removed nodes, even in nested inputs.
  const removed=new Set(excluded);
  function hasRemoved(value){
    if(Array.isArray(value)){
      if(value.length===2&&removed.has(String(value[0]))&&Number.isInteger(value[1]))return true;
      return value.some(hasRemoved);
    }
    return !!value&&typeof value==="object"&&Object.values(value).some(hasRemoved);
  }
  if(Object.values(kept).some(node=>hasRemoved(node.inputs)))throw new Error("genjutsu_workflow_removed_node_link");
  validateGenjutsuGraph(kept);
  if(Object.keys(kept).length!==audit.node_count)throw new Error("genjutsu_workflow_changed");
  return {workflow:excluded.length?JSON.stringify(kept):null,excluded,node_count:audit.node_count};
}

const receiptTaskId = value => typeof value === "string" && /^\d{10,30}$/.test(value) ? value : "";
export async function createGenjutsuReceipt(key, inputs, fetcher = fetch) {
  let response;
  try {
    response = await fetcher(RUNNINGHUB + "/task/openapi/create",{
      method:"POST",headers:{Authorization:"Bearer " + key,"Content-Type":"application/json"},
      body:JSON.stringify({...inputs,addMetadata:true,apiKey:key}),redirect:"error",
      signal:AbortSignal.timeout(45000)
    });
  } catch (error) {
    return {kind:"uncertain",diagnostic:{reason:["TimeoutError","AbortError"].includes(error?.name) ? "timeout" : "network_error"}};
  }
  const payload = await response.json().catch(() => null);
  const rawCode = payload?.code;
  const code = (typeof rawCode === "number" || (typeof rawCode === "string" && /^\d{1,4}$/.test(rawCode))) && Number.isSafeInteger(Number(rawCode)) && Number(rawCode)>=0 && Number(rawCode)<=9999 ? Number(rawCode) : null;
  const diagnostic = {http_status:response.status,provider_code:code,...(code===433?{validation:validationDiagnostic(payload)}:{})};
  const nested = receiptTaskId(payload?.data?.taskId);
  const root = receiptTaskId(payload?.taskId);
  const anyId = payload?.data?.taskId != null || payload?.taskId != null;
  if (nested && root && nested !== root) return {kind:"uncertain",diagnostic:{...diagnostic,reason:"conflicting_ids"}};
  const task = nested || root;
  if (response.ok && code === 0 && nested) return {kind:"accepted",task,diagnostic};
  // Some receipts expose a task ID despite a nonstandard envelope. Verify it
  // by a read-only status request; do not send another create.
  if (task) {
    const status = await runningHub(key,"/task/openapi/status",{taskId:task},fetcher).catch(()=>null);
    const reportedId = status?.data?.taskId ?? status?.taskId;
    if ((reportedId == null || receiptTaskId(reportedId) === task) &&
        ["QUEUED","RUNNING","SUCCESS","FAILED","CANCELED"].includes(confirmedProviderStatus(status))) {
      return {kind:"accepted",task,diagnostic:{...diagnostic,reason:"status_verified"}};
    }
    return {kind:"uncertain",diagnostic:{...diagnostic,reason:"receipt_id_unverified",candidate_task_id:task}};
  }
  const enumName = createRejections.get(code);
  const message = String(payload?.msg ?? payload?.message ?? "").trim();
  // A known documented rejection with no task ID is distinct from a lost receipt.
  if (!anyId && enumName && enumName === message && response.ok) {
    return {kind:[415,421,814].includes(code) ? "capacity" : "rejected",diagnostic:{...diagnostic,reason:enumName}};
  }
  return {kind:"uncertain",diagnostic:{...diagnostic,reason:!payload?"invalid_response":anyId?"invalid_task_id":"unconfirmed_response"}};
}

async function providerAccess(key, fetcher) {
  if (!key) return false;
  try {
    const data = await runningHub(key,"/api/openapi/getJsonApiFormat",{ workflowId:VYSSEA },fetcher);
    if (Number(data.code) !== 0) return false;
    validateVyssea(data);
    return true;
  } catch { return false; }
}

export async function genjutsuReadiness({ key, gemini, fetcher = fetch }) {
  const [rh,google] = await Promise.all([
    key().then(value => providerAccess(value,fetcher)).catch(() => false),
    gemini().then(async secret => {
      if (!secret) return { configured:false,available:false };
      try {
        const response = await fetcher("https://generativelanguage.googleapis.com/v1beta/models/" + GENJUTSU_MODEL,{
          headers:{ "x-goog-api-key":secret },signal:AbortSignal.timeout(10000)
        });
        const body = await response.json();
        return { configured:true,available:response.ok && body.supportedGenerationMethods?.includes("generateContent") === true };
      } catch { return { configured:true,available:false }; }
    }).catch(() => ({ configured:false,available:false }))
  ]);
  return { active:true,workflowId:VYSSEA,model:GENJUTSU_MODEL,
    queue:{ promptConcurrency:1,videoConcurrency:1 },
    readiness:{ ready:rh && google.available, runninghub:{ available:rh }, gemini:google } };
}

function asset(file, types, limit) {
  return file && types.has(file.type) && Number.isSafeInteger(file.size) && file.size > 0 && file.size <= limit
    ? { name:String(file.name || "mídia").slice(0,200), type:file.type,size:file.size }
    : null;
}
async function findParent(db,userId,id) {
  const [row] = await db.query(
    "select * from public.face_swap_jobs where id=$1::uuid and user_id=$2::uuid and hidden_at is null and meta->>'neon_genjutsu'='true'",
    [id,userId]
  );
  return row;
}

export async function fixedModels(db,userId) {
  return db.query(
    `select m.model_key,p.id,p.storage_path,p.mime_type,p.size_bytes from public.genjutsu_v3_models m
     join public.genjutsu_v3_model_photos p on p.id=m.photo_id and p.user_id=m.user_id and p.model_key=m.model_key
     where m.user_id=$1::uuid`,[userId]
  );
}

export async function genjutsuModels({ db,storage,sign },userId) {
  const rows = await fixedModels(db,userId);
  if (!rows.length) return [];
  const config = await storage();
  return FIXED_GENJUTSU_MODELS.flatMap(model => {
    const photo = rows.find(row => row.model_key === model.key && row.storage_path?.startsWith(userId + "/") &&
      images.has(row.mime_type) && Number(row.size_bytes) > 0 && Number(row.size_bytes) <= 10*1024*1024);
    return photo ? [{ ...model,photo_id:photo.id,photo_url:sign(config,"GET",photo.storage_path),
      mime_type:photo.mime_type,size_bytes:Number(photo.size_bytes) }] : [];
  });
}

export async function genjutsuTicket(deps,userId,body) {
  const { db,storage,sign,verify,fetcher = fetch } = deps;
  const id = String(body.job_id || "");
  const duration = body.duration_seconds;
  if(duration>15)return bad(400,"vyssea_duration","O VYSSEA aceita vídeos de até 15 segundos.");
  const video = asset(body.original,videos,30*1024*1024);
  if (body.input_mode !== "manual_frame" || (body.reuse && Object.keys(body.reuse).length)) {
    return bad(409,"genjutsu_direct_frame_required","Use o formulário principal com vídeo e frame ou escolha uma modelo fixa.");
  }
  let sheet=null;
  if(body.sheet_id){
    if(body.character_id!=="luma"||body.model_key||body.photo_id||body.reference||!uuid.test(String(body.sheet_id)))return bad(400,"genjutsu_sheet_invalid","Escolha a folha manual da Luma.");
    [sheet]=await savedSheets(db,userId,"luma",body.sheet_id);
    if(!sheet||sheet.label!=="Luma — Folha manual")return bad(409,"genjutsu_sheet_unavailable","A folha manual da Luma não está disponível.");
  }
  const model = body.model_key ? FIXED_GENJUTSU_MODELS.find(item => item.key === body.model_key) : null;
  const photo = model ? (await fixedModels(db,userId)).find(row => row.model_key === model.key &&
    row.id === body.photo_id && row.storage_path?.startsWith(userId + "/")) : null;
  if (body.model_key && !photo) return bad(409,"genjutsu_model_unavailable","A foto fixa mudou ou está indisponível. Selecione a modelo novamente.");
  const image = asset(sheet ? {name:"Luma — Folha manual",type:sheet.mime_type,size:Number(sheet.size_bytes)} : photo ? { name:model.name,type:photo.mime_type,size:Number(photo.size_bytes) } : body.reference,
    images,10*1024*1024);
  if (!uuid.test(id) || !video || !image || !Number.isFinite(duration) || duration <= 0 ||
      (body.manual_prompt != null && (typeof body.manual_prompt !== "string" || body.manual_prompt.length > 64000 || body.manual_prompt.includes("\0")))) {
    return bad(400,"genjutsu_input_invalid","Envie vídeo de até 30 MiB e frame JPG, PNG ou WebP de até 10 MiB.");
  }
  const prompt = body.manual_prompt?.trim() || "";
  const existing = await findParent(db,userId,id);
  if (existing?.production_job_id) return result(200,{ ok:true,registered:true,job_id:id });
  const readiness = (await genjutsuReadiness(deps)).readiness;
  if (!readiness.runninghub.available || (!prompt && !readiness.ready)) {
    return bad(409,"genjutsu_provider_unavailable",readiness.runninghub.available ?
      "Cadastre a chave Gemini nas Configurações ou preencha um prompt manual." :
      "O RunningHub não confirmou acesso ao workflow GENJUTSU.");
  }

  const prefix = userId + "/face-swap-inputs/neon-genjutsu/" + id + "/";
  const videoPath = prefix + "video";
  const imagePath = prefix + "frame";
  const meta = { neon_genjutsu:true, pipeline_version:2,source:"face_swap_natural",input_mode:"manual_frame",
    video_workflow:{key:"genjutsu",workflowId:VYSSEA,outputNodeId:"170"},stage:"upload",pipeline_status:"UPLOADING",
    source_duration_seconds:duration,...(prompt ? { manual_prompt:prompt } : {}),
    ...(model ? { fixed_photo_id:photo.id,character_id:model.key,character_name:model.name,tags:[model.tag] } : {}),
    ...(sheet ? {character_sheet_id:sheet.id,character_sheet_sha256:sheet.sha256,character_sheet_label:sheet.label,character_id:"luma",character_name:"Luma",tags:["LUMA"]} : {}) };
  await db.query(
    `insert into public.face_swap_jobs(id,user_id,storage_provider,original_storage_path,original_file_name,
       original_mime_type,original_size_bytes,frame_storage_path,frame_file_name,frame_mime_type,frame_size_bytes,status,auto_send,meta)
     values($1::uuid,$2::uuid,'r2',$3,$4,$5,$6,$7,$8,$9,$10,'cancelled',false,$11::jsonb)
     on conflict(id) do nothing`,
    [id,userId,videoPath,video.name,video.type,video.size,imagePath,image.name,image.type,image.size,JSON.stringify(meta)]
  );
  const job = await findParent(db,userId,id);
  if (!job || job.original_storage_path !== videoPath || job.frame_storage_path !== imagePath ||
      Number(job.original_size_bytes) !== video.size || Number(job.frame_size_bytes) !== image.size ||
      job.original_mime_type !== video.type || job.frame_mime_type !== image.type ||
      job.meta?.source_duration_seconds !== duration || (job.meta?.manual_prompt || "") !== prompt ||
      (job.meta?.fixed_photo_id || null) !== (photo?.id || null) ||
      (job.meta?.character_sheet_id || null)!==(sheet?.id||null) ||
      (job.meta?.character_sheet_sha256 || null)!==(sheet?.sha256||null)) {
    return bad(409,"genjutsu_inputs_changed","Os arquivos ou o prompt deste envio mudaram. Crie um novo envio.");
  }
  if (job.production_job_id) return result(200,{ ok:true,registered:true,job_id:id });
  const config = await storage();
  if(sheet){
    const copied=await verify(config,imagePath,image.size).then(()=>true,()=>false);
    if(!copied){
      const bytes=await readSavedSheet({sign,fetcher},config,sheet,userId);
      const uploaded=await fetcher(sign(config,"PUT",imagePath),{method:"PUT",body:bytes,headers:{"Content-Type":image.type},signal:AbortSignal.timeout(20000),redirect:"error"});
      if(!uploaded.ok)return bad(502,"genjutsu_sheet_copy_failed");
      await verify(config,imagePath,image.size);
    }
  }
  if (photo) {
    const copied = await verify(config,imagePath,image.size).then(() => true,() => false);
    if (!copied) {
      const source = await fetcher(sign(config,"GET",photo.storage_path),{signal:AbortSignal.timeout(15000),redirect:"error"});
      const blob = await boundedMedia(source,image.type,10*1024*1024);
      if (blob.size !== image.size) return bad(409,"genjutsu_model_size_mismatch");
      const uploaded = await fetcher(sign(config,"PUT",imagePath),{
        method:"PUT",body:blob,headers:{"Content-Type":image.type},signal:AbortSignal.timeout(20000),redirect:"error"
      });
      if (!uploaded.ok) return bad(502,"genjutsu_model_copy_failed");
    }
  }
  return result(200,{ ok:true,job_id:id,
    original:{ path:videoPath,upload_url:sign(config,"PUT",videoPath),content_type:video.type,provider:"r2" },
    reference:(photo||sheet) ? null : { path:imagePath,upload_url:sign(config,"PUT",imagePath),content_type:image.type,provider:"r2" }
  });
}

export async function completeGenjutsu({ db,storage,verify },userId,id) {
  if (!uuid.test(id)) return bad(400,"job_id_invalid");
  const job = await findParent(db,userId,id);
  if (!job) return bad(404,"job_not_found");
  if (job.production_job_id) return result(200,{ ok:true,job_id:id });
  const config = await storage();
  try {
    await Promise.all([
      verify(config,job.original_storage_path,Number(job.original_size_bytes)),
      verify(config,job.frame_storage_path,Number(job.frame_size_bytes))
    ]);
  } catch { return bad(409,"genjutsu_upload_unconfirmed","O armazenamento ainda não confirmou os dois arquivos."); }
  const meta = { neon_genjutsu:true,workflow_key:"genjutsu",workflow_id:job.meta.video_workflow?.workflowId===VYSSEA ? VYSSEA : GENJUTSU_WORKFLOW_ID,image_pipeline_version:"2",
    source_duration_seconds:job.meta.source_duration_seconds,
    character_id:job.meta.character_id || null,character_name:job.meta.character_name || null,...(job.meta.character_sheet_id?{character_sheet_id:job.meta.character_sheet_id,character_sheet_label:job.meta.character_sheet_label,character_sheet_sha256:job.meta.character_sheet_sha256,tags:["LUMA"]}:{}) };
  if (job.meta.manual_prompt) {
    meta.genjutsu_prompt = await createManualGenjutsuPrompt(job.meta.manual_prompt,job.meta.source_duration_seconds,id);
  }
  const [linked] = await db.query(
    `with parent as (
       select * from public.face_swap_jobs where id=$1::uuid and user_id=$2::uuid and hidden_at is null
         and production_job_id is null and meta->>'neon_genjutsu'='true' and meta->>'stage'='upload' for update
     ), child as (
       insert into public.production_jobs(id,user_id,storage_provider,original_storage_path,original_file_name,
         original_mime_type,original_size_bytes,frame_storage_path,frame_file_name,frame_mime_type,frame_size_bytes,
         status,max_attempts,meta)
       select id,user_id,'r2',original_storage_path,original_file_name,original_mime_type,original_size_bytes,
         frame_storage_path,frame_file_name,frame_mime_type,frame_size_bytes,'motion_waiting',3,$3::jsonb from parent
       returning id
     )
     update public.face_swap_jobs f set production_job_id=child.id,status='ready',updated_at=now(),
       meta=(f.meta-'manual_prompt')||'{"stage":"motion","pipeline_status":"MOTION_QUEUED"}'::jsonb
     from child where f.id=child.id returning f.id`,
    [id,userId,JSON.stringify(meta)]
  );
  if (!linked && !(await findParent(db,userId,id))?.production_job_id) return bad(409,"genjutsu_queue_unconfirmed");
  return result(200,{ ok:true,job_id:id });
}

async function boundedMedia(response,type,max) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > max) throw new Error("genjutsu_media_unavailable");
  const chunks = [];
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value,done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new Error("genjutsu_media_too_large");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (!size) throw new Error("genjutsu_media_empty");
  return new Blob(chunks,{ type });
}

// Use the provider's documented multipart resource upload for standard load nodes.
const RH_MEDIA_TYPES={"video/mp4":"mp4","video/quicktime":"mov","image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
const rhFileRef = value => typeof value==="string" && value.length<=256 && /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{2,8}$/.test(value) && !value.split("/").some(p=>p==="."||p==="..");
export async function uploadGenjutsuMedia({token,fetcher=fetch,address,type,size,kind}){
  const extension=RH_MEDIA_TYPES[type], max=kind==="video"?30000000:10*1024*1024;
  if(!extension || !Number.isSafeInteger(size) || size<=0 || size>max) {
    if(kind==="video" && Number.isSafeInteger(size) && size>0 && (type==="video/webm"||size>max))return address; // Preserve legacy direct-link path for unsupported/larger videos.
    throw new Error("genjutsu_media_invalid");
  }
  const blob=await boundedMedia(await fetcher(address,{method:"GET",signal:AbortSignal.timeout(30000),redirect:"error"}),type,max);
  if(blob.size!==size)throw new Error("genjutsu_media_size_mismatch");
  const form=new FormData();form.set("apiKey",token);form.set("fileType","input");form.set("file",blob,kind+"."+extension);
  const response=await fetcher(RUNNINGHUB+"/task/openapi/upload",{method:"POST",headers:{Authorization:"Bearer "+token},body:form,signal:AbortSignal.timeout(60000),redirect:"error"});
  const data=await response.json().catch(()=>null);
  if(!response.ok || Number(data?.code)!==0 || !rhFileRef(data?.data?.fileName))throw new Error("runninghub_media_upload_failed");
  return data.data.fileName;
}

// Exact provider storage hosts; Tencent COS host is published in RunningHub's
// workflow API example. Never allow an entire shared object-storage domain.
const RH_OUTPUT_HOSTS = new Set(["rh-images.xiaoyaoyou.com","rh-hk-images.xiaoyaoyou.com","rh-images-1252422369.cos.ap-beijing.myqcloud.com"]);
export function outputAddress(raw) {
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !(RH_OUTPUT_HOSTS.has(host) || ["runninghub.ai","runninghub.cn","rh-assets.com"].some(domain => host === domain || host.endsWith("." + domain)))) {
    throw new Error("runninghub_output_origin_invalid");
  }
  return url.href;
}

async function processJob(deps,job,lease) {
  const { db,storage,sign,verify,key,gemini,fetcher = fetch } = deps;
  const token = await key();
  if (!token) throw new Error("runninghub_key_missing");
  const rh = (path,body) => runningHub(token,path,body,fetcher);
  const isMotionV7 = job.meta.neon_motion_v7 === true;
  const dual = !isMotionV7 && job.meta.workflow_id===VYSSEA;
  const workflowId = dual ? VYSSEA : GENJUTSU_WORKFLOW_ID;
  const results = dual && job.runninghub_task_id && job.meta.vyssea_results?.task===job.runninghub_task_id ? job.meta.vyssea_results : {};
  const outputNodeId = dual ? (results[24] ? variants[30] : variants[24]) : isMotionV7 ? motionV7.previewNodeId : workflow.outputNodeId;
  const resultType = isMotionV7 ? "motion-v7" : "genjutsu";
  const doUpdate = (sql, params = []) => db.query(sql,[job.id,lease,...params]);
  const checkpoint = async state => {
    const rows = await doUpdate(
      "update public.production_jobs set meta=jsonb_set(meta,'{genjutsu_prompt}',$3::jsonb),locked_at=now() where id=$1::uuid and locked_by=$2 returning id",
      [JSON.stringify(state)]
    );
    if (!rows.length) throw new Error("genjutsu_lease_lost");
    job.meta.genjutsu_prompt = state;
  };

  if (!job.runninghub_task_id) {
    if (job.meta.pipeline_dispatch_intent) throw new Error("runninghub_dispatch_unconfirmed");
    if (![job.original_storage_path,job.frame_storage_path].every(path => typeof path === "string" && path.startsWith(job.user_id + "/"))) {
      throw new Error("genjutsu_input_owner_mismatch");
    }
    const config = await storage();
    if (!isMotionV7 && job.meta.genjutsu_prompt?.status !== "complete") {
      const secret = await gemini();
      if (!secret) throw new Error("gemini_api_key_missing");
      const previous = job.meta.genjutsu_prompt;
      if (previous?.status === "generating" && !previous.interactionId) throw new Error("gemini_dispatch_unconfirmed");
      const resume = !!(previous?.video && previous?.image &&
        (previous.interactionId || [previous.video,previous.image].every(file => Date.parse(file.expirationTime) > Date.now())));
      const read = async (path,type,limit) => boundedMedia(await fetcher(sign(config,"GET",path),{
        signal:AbortSignal.timeout(30000),redirect:"error"
      }),type,limit);
      const [video,image] = resume
        ? [new Blob(["saved"],{ type:previous.video.mimeType }),new Blob(["saved"],{ type:previous.image.mimeType })]
        : await Promise.all([read(job.original_storage_path,job.original_mime_type,30*1024*1024),
                             read(job.frame_storage_path,job.frame_mime_type,10*1024*1024)]);
      const prepared = await prepareGenjutsuPrompt({ apiKey:secret,video,image,resumeUploadedFiles:resume,
        durationSeconds:Number(job.meta.source_duration_seconds),state:previous,checkpoint,fetcher });
      if (!prepared.ready) return { state:"prompt_pending",retryAt:prepared.state.retryAt };
    }
    let inputs;
    if(isMotionV7)inputs=await motionV7Inputs(rh,deps,config,job);
    else{
      const graph=await rh("/api/openapi/getJsonApiFormat",{workflowId});
      if(dual)validateVyssea(graph);
      const cleaned=dual ? {excluded:[],node_count:null} : genjutsuApiWorkflow(graph);
      const jobMedia = {video:{path:job.original_storage_path,type:job.original_mime_type,size:Number(job.original_size_bytes)},
        image:{path:job.frame_storage_path,type:job.frame_mime_type,size:Number(job.frame_size_bytes)}};
      const prior=job.meta.runninghub_uploaded_inputs;
      const receiptFresh=prior && Date.parse(prior.created_at)>Date.now()-20*60*1000;
      const saved={created_at:receiptFresh?prior.created_at:new Date().toISOString()};
      const resolve=async kind=>{
        const item=jobMedia[kind], old=receiptFresh?prior[kind]:null;
        if(old?.path===item.path&&old?.size===item.size&&old?.type===item.type&&rhFileRef(old?.ref)){
          saved[kind]=old;return old.ref;
        }
        const ref=await uploadGenjutsuMedia({token,fetcher,address:sign(config,"GET",item.path,3600),type:item.type,size:item.size,kind});
        if(rhFileRef(ref))saved[kind]={...item,ref};
        return ref;
      };
      const [videoRef,imageRef]=await Promise.all([resolve("video"),resolve("image")]);
      const [savedLease]=await doUpdate(
        `update public.production_jobs set meta=meta||jsonb_build_object('runninghub_uploaded_inputs',$3::jsonb,'runninghub_api_graph',$4::jsonb),locked_at=now()
          where id=$1::uuid and locked_by=$2 and runninghub_task_id is null and meta->>'pipeline_dispatch_intent' is null returning id`,[JSON.stringify(saved),JSON.stringify({excluded:cleaned.excluded,node_count:cleaned.node_count})]);
      if(!savedLease)throw new Error("genjutsu_lease_lost");
      inputs=await genjutsuExecutionInputs(workflowId,videoRef,imageRef,job.meta.genjutsu_prompt);
      if(dual)inputs=vysseaInputs(inputs);
      if(cleaned.workflow)inputs={...inputs,workflow:cleaned.workflow};
    }
    await deps.beforeSubmit?.(job.user_id);
    const written = await doUpdate(
      `update public.production_jobs set meta=meta||jsonb_build_object('pipeline_dispatch_intent',$3::text,'pipeline_dispatch_uncertain',true),
         status='uploading',updated_at=now() where id=$1::uuid and locked_by=$2 and runninghub_task_id is null
         and hidden_at is null and meta->>'pipeline_dispatch_intent' is null returning id`,[crypto.randomUUID()]
    );
    if (!written.length) throw new Error("runninghub_dispatch_unconfirmed");
    job.meta.pipeline_dispatch_intent = true;
    if (!isMotionV7) {
      const receipt = await createGenjutsuReceipt(token,inputs,fetcher);
      const info = JSON.stringify(receipt.diagnostic);
      if (receipt.kind === "accepted") {
        const saved = await retryNeonOperation(() => doUpdate(
          `update public.production_jobs set runninghub_task_id=$3,status='queued',progress=38,
             meta=(meta-'provider_queue_waiting')||jsonb_build_object('pipeline_dispatch_uncertain',false,'provider_status','QUEUED','runninghub_dispatch_diagnostic',$4::jsonb),updated_at=now()
             where id=$1::uuid and locked_by=$2 and (runninghub_task_id is null or runninghub_task_id=$3) returning id`,[receipt.task,info]
        ));
        if (!saved.length) throw new Error("runninghub_dispatch_unconfirmed");
        return {state:"queued"};
      }
      if (receipt.kind === "capacity") {
        await doUpdate(
          `update public.production_jobs set status='motion_waiting',meta=(meta-'pipeline_dispatch_intent'-'pipeline_dispatch_uncertain')||jsonb_build_object('provider_queue_waiting',true,'runninghub_dispatch_diagnostic',$3::jsonb)
             where id=$1::uuid and locked_by=$2 and runninghub_task_id is null`,[info]
        );
        return {state:"provider_capacity",retryAt:new Date(Date.now()+60000).toISOString()};
      }
      if (receipt.kind === "rejected") {
        await doUpdate(
          `update public.production_jobs set status='failed',completed_at=now(),last_error=$3,
             meta=(meta-'pipeline_dispatch_intent')||jsonb_build_object('pipeline_dispatch_uncertain',false,'provider_status','REJECTED','retry_scope_hold','runninghub_explicit_rejection','runninghub_dispatch_diagnostic',$4::jsonb)
             where id=$1::uuid and locked_by=$2 and runninghub_task_id is null`,
          ["RunningHub recusou o envio: "+receipt.diagnostic.reason+" ("+receipt.diagnostic.provider_code+").",info]
        );
        return {state:"rejected",error:receipt.diagnostic.reason};
      }
      await doUpdate(
        `update public.production_jobs set meta=meta||jsonb_build_object('runninghub_dispatch_diagnostic',$3::jsonb,'retry_scope_hold','runninghub_dispatch_uncertain')
           where id=$1::uuid and locked_by=$2 and runninghub_task_id is null`,[info]
      );
      throw new Error("runninghub_dispatch_unconfirmed");
    }
    const confirmation = await rh("/task/openapi/create",{ ...inputs,addMetadata:true });
    const task = String(confirmation?.data?.taskId || "");
    const rejection = String(confirmation?.msg || confirmation?.message || "").toUpperCase().trim();
    if (!task && ([421,814].includes(Number(confirmation.code)) || ["TASK_QUEUE_MAXED","PERSONAL_QUEUE_COUNT_LIMIT"].includes(rejection))) {
      await doUpdate(
        `update public.production_jobs set status='motion_waiting',
           meta=(meta-'pipeline_dispatch_intent'-'pipeline_dispatch_uncertain')||'{"provider_queue_waiting":true}'::jsonb
         where id=$1::uuid and locked_by=$2 and runninghub_task_id is null`
      );
      return { state:"provider_capacity",retryAt:new Date(Date.now()+9000).toISOString() };
    }
    if (Number(confirmation.code) !== 0 || !/^\d{10,30}$/.test(task)) throw new Error("runninghub_dispatch_unconfirmed");
    await retryNeonOperation(() => doUpdate(
      `update public.production_jobs set runninghub_task_id=$3,status='queued',progress=38,
         meta=(meta-'provider_queue_waiting')||'{"pipeline_dispatch_uncertain":false,"provider_status":"QUEUED"}'::jsonb,updated_at=now()
         where id=$1::uuid and locked_by=$2 and (runninghub_task_id is null or runninghub_task_id=$3)`,[task]
    ));
    return { state:"queued" };
  }

  const id = job.runninghub_task_id;
  const [status,outputs] = await Promise.all([
    rh("/task/openapi/status",{ taskId:id }).catch(() => null),
    rh("/task/openapi/outputs",{ taskId:id }).catch(() => null)
  ]);
  const providerStatus = confirmedProviderStatus(status);
  const files = Number(outputs?.code) === 0 && Array.isArray(outputs?.data) ? outputs.data : [];
  const findOutput = nodeId => files.find(item =>
    String(item.nodeId ?? item.node_id) === nodeId && typeof item.fileUrl === "string");
  const output = findOutput(outputNodeId) || (isMotionV7 ? findOutput(motionV7.outputNodeId) : null);
  const savedNodeId = output ? String(output.nodeId ?? output.node_id) : outputNodeId;
  const channel = outputs?.data?.netWssUrl;
  let observedFailure = job.meta.neon_provider_failure || null;
  let watchedMs = 0;
  let address;
  if(output){
    // The result came from the authenticated task output endpoint. Keep only
    // the hostname and status for diagnostics, not signed URLs or file paths.
    let host=null;
    try{const u=new URL(output.fileUrl);if(/^[a-z0-9.-]{1,253}$/i.test(u.hostname))host=u.hostname.toLowerCase();}catch{}
    const evidence={node_id:savedNodeId,host};
    await doUpdate(`update public.production_jobs set meta=meta||jsonb_build_object('runninghub_output_origin',$3::jsonb,
      'provider_status',coalesce(nullif($4::text,''),meta->>'provider_status'))
      where id=$1::uuid and locked_by=$2 and runninghub_task_id=$5`,[JSON.stringify(evidence),providerStatus,id]);
    address=outputAddress(output.fileUrl);
  }else address=genjutsuViewAddress(channel,job.meta.neon_capture_file,id,outputNodeId);
  if (!address && providerStatus === "RUNNING" && channel) {
    const watch = deps.watchOutput || watchGenjutsuOutput;
    const beforeWatch = Date.now();
    // Observability only: never interrupt capture or dispatch if the node stream fails.
    let nodeNames = {}, telemetry = job.meta.runninghub_telemetry;
    let pendingTelemetry = Promise.resolve(), lastTelemetryWrite = 0, latestTelemetry = null;
    if (!isMotionV7) {
      if(cachedWorkflow!==workflowId){cachedWorkflow=workflowId;nodeNameCache={};nodeNamesFetchedAt=0;}
      nodeNames=nodeNameCache;
      if(Date.now()-nodeNamesFetchedAt>300000&&!nodeNamesRequest){
        nodeNamesFetchedAt=Date.now();
        nodeNamesRequest=rh("/api/openapi/getJsonApiFormat",{workflowId})
          .then(graph=>{if(Number(graph?.code)===0){Object.assign(nodeNameCache,graphNodeNames(graph));}})
          .catch(()=>{}).finally(()=>{nodeNamesRequest=null;});
      }
    }
    const persistTelemetry = () => {
      if(!latestTelemetry)return;
      const snapshot=latestTelemetry;latestTelemetry=null;lastTelemetryWrite=Date.now();
      pendingTelemetry=pendingTelemetry.then(()=>doUpdate(
        `update public.production_jobs set meta=meta||jsonb_build_object('runninghub_telemetry',$3::jsonb)
         where id=$1::uuid and locked_by=$2 and runninghub_task_id=$4`,[JSON.stringify(snapshot),id]
      )).catch(()=>{});
    };
    const file = await watch(channel,id,{
      nodeId:outputNodeId,
      telemetry,nodeNames,
      onTelemetry:isMotionV7?undefined:state=>{
        latestTelemetry=state;
        if(Date.now()-lastTelemetryWrite>=3000)persistTelemetry();
      },
      timeout:Math.min(65000,Math.max(1000,(deps.monitorDeadline || Date.now()+20000)-Date.now())),
      onFailure:event => {
        observedFailure = genjutsuFailureDetail({ failedReason:event }) || observedFailure;
      }
    });
    persistTelemetry();await pendingTelemetry;
    watchedMs = Date.now()-beforeWatch;
    if (observedFailure && observedFailure !== job.meta.neon_provider_failure) {
      const [recorded] = await retryNeonOperation(() => doUpdate(
        `update public.production_jobs set meta=meta||jsonb_build_object('neon_provider_failure',$3::text)
         where id=$1::uuid and locked_by=$2 and runninghub_task_id=$4 returning id`,[observedFailure,id]
      ));
      if (!recorded) throw new Error("genjutsu_lease_lost");
    }
    address = genjutsuViewAddress(channel,file,id,outputNodeId);
    if (address) {
      const [checkpointed] = await retryNeonOperation(() => doUpdate(
        `update public.production_jobs set meta=meta||jsonb_build_object('neon_capture_file',$3::jsonb)
         where id=$1::uuid and locked_by=$2 and runninghub_task_id=$4 and result_video_id is null returning id`,
        [JSON.stringify(file),id]
      ));
      if (!checkpointed) throw new Error("genjutsu_lease_lost");
    }
  }
  async function saveVideo(address,path,config){
    const response = await fetcher(address,{ redirect:"error",signal:AbortSignal.timeout(45000) });
    const media = await boundedMedia(response,"video/mp4",BOUND);
    const head = new Uint8Array(await media.slice(0,64).arrayBuffer());
    if (new TextDecoder().decode(head.slice(4,8)) !== "ftyp") throw new Error("genjutsu_output_format_invalid");

    const write = await fetcher(sign(config,"PUT",path),{ method:"PUT",body:media,headers:{ "Content-Type":"video/mp4" },
      redirect:"error",signal:AbortSignal.timeout(45000) });
    if (!write.ok) throw new Error("genjutsu_output_storage_failed");
    await verify(config,path,media.size);
    return media;
  }
  if(dual){
    const next={...results,task:id};
    for(const [fps,node] of Object.entries(variants)){
      if(next[fps])continue;
      const file=findOutput(node);
      const source=file ? outputAddress(file.fileUrl) : node===outputNodeId ? address : null;
      if(!source)continue;
      const path=job.user_id+"/production-results/vyssea/"+job.id+"/"+id+"-"+fps+".mp4";
      const {size}=await saveVideo(source,path,await storage());
      next[fps]={path,size,node};
      const [saved]=await doUpdate(
        `update public.production_jobs set meta=jsonb_set(meta,'{vyssea_results}',$3::jsonb),locked_at=now()
         where id=$1::uuid and locked_by=$2 and runninghub_task_id=$4 and hidden_at is null returning id`,
        [JSON.stringify(next),id]);
      if(!saved)throw new Error("genjutsu_lease_lost");
    }
    if(next[24]&&next[30]){
      const main=next[30];
      const [saved]=await doUpdate(
        `with owned as (select id from public.production_jobs where id=$1::uuid and locked_by=$2 and runninghub_task_id=$5 and hidden_at is null for update),
         video as (insert into public.videos(id,storage_path,storage_provider,file_name,mime_type,size_bytes,status,platform,caption,media_clean_status)
           select id,$3,'r2','vyssea-30-'||left(id::text,8)||'.mp4','video/mp4',$4,'ready','instagram','','skipped' from owned
           on conflict(id) do update set storage_path=excluded.storage_path,size_bytes=excluded.size_bytes returning id)
         update public.production_jobs j set result_storage_path=$3,result_video_id=video.id,progress=100,status='ready',
         completed_at=now(),updated_at=now(),last_error=null,
         meta=(j.meta-'neon_capture_file')||jsonb_build_object('result_node_id','170','result_storage_provider','r2','provider_status',$6::text)
         from video where j.id=video.id returning j.id`,[main.path,main.size,id,providerStatus]);
      if(!saved)throw new Error("genjutsu_lease_lost");
      return {state:"ready"};
    }
    address=null;
    if(providerStatus==="SUCCESS" && Number(outputs?.code)===0 && Array.isArray(outputs.data)){
      const count=Number(job.meta.vyssea_polls||0)+1;
      await doUpdate(`update public.production_jobs set meta=meta||jsonb_build_object('vyssea_polls',$3::int,'provider_status','SUCCESS'),
        status=case when $3::int>=12 then 'failed' else status end,last_error=$4
        where id=$1::uuid and locked_by=$2`,[count,"Aguardando saída VYSSEA de "+[24,30].filter(f=>!next[f]).join(" e ")+" fps."]);
      return {state:count>=12?"failed":"awaiting_outputs",retryAt:new Date(Date.now()+15000).toISOString()};
    }
  }
  if (address) {
    const config = await storage();
    const path = job.user_id + "/production-results/neon-" + resultType + "/" + job.id + ".mp4";
    const media = await saveVideo(address,path,config);
    const [saved] = await doUpdate(
      `with owned as (select id from public.production_jobs where id=$1::uuid and locked_by=$2 and runninghub_task_id=$5 for update),
       video as (
         insert into public.videos(id,storage_path,storage_provider,file_name,mime_type,size_bytes,status,platform,caption,media_clean_status)
         select id,$3,'r2',$8::text||'-'||left(id::text,8)||'.mp4','video/mp4',$4,'ready','instagram','','skipped' from owned
         on conflict(id) do update set storage_path=excluded.storage_path,size_bytes=excluded.size_bytes returning id
       )
       update public.production_jobs j set result_storage_path=$3,result_video_id=video.id,progress=100,status='ready',
         completed_at=now(),updated_at=now(),last_error=null,
         meta=(j.meta-'neon_capture_cancel_task_id')||jsonb_build_object('result_node_id',$7::text,'result_storage_provider','r2',
           'provider_status',coalesce(nullif($6::text,''),j.meta->>'provider_status'))
       from video where j.id=video.id returning j.id`,[path,media.size,id,providerStatus,savedNodeId,resultType]
    );
    if (!saved) throw new Error("genjutsu_lease_lost");
    return { state:"ready",capture:output ? "provider_result" : "node_event" };
  }
  if (["FAILED","CANCELED","CANCELLED"].includes(providerStatus)) {
    await doUpdate(
      `update public.production_jobs set status=$3,completed_at=now(),last_error=$4,
         meta=meta||jsonb_build_object('provider_status',$5::text),updated_at=now() where id=$1::uuid and locked_by=$2`,
      [providerStatus === "FAILED" ? "failed" : "cancelled",
        providerStatus === "FAILED" ? genjutsuFailureDetail(outputs) || observedFailure || GENERIC_FAILURE : null,providerStatus]
    );
    return { state:providerStatus.toLowerCase() };
  }
  if (providerStatus === "SUCCESS") {
    await doUpdate(
      `update public.production_jobs set meta=meta||'{"provider_status":"SUCCESS"}'::jsonb,updated_at=now()
       where id=$1::uuid and locked_by=$2`
    );
  }
  if (providerStatus === "RUNNING") {
    await doUpdate(
      `update public.production_jobs set status='running',progress=greatest(progress,62),started_at=coalesce(started_at,now()),
         meta=meta||jsonb_build_object('provider_status','RUNNING','provider_status_task_id',$3::text),
         updated_at=now() where id=$1::uuid and locked_by=$2`,[id]
    );
  }
  return { state:providerStatus === "SUCCESS" ? "awaiting_output_" + outputNodeId : "awaiting_provider", output_channel:!!channel,watched_ms:watchedMs };
}

function confirmedProviderStatus(response) {
  if (Number(response?.code) !== 0) return "";
  const status = String(response?.data?.taskStatus || response?.data?.status || response?.data || "").trim().toUpperCase();
  return status === "CANCEL" ? "CANCELED" : status;
}

export function genjutsuFailureDetail(response) {
  const reason = response?.data?.failedReason || response?.failedReason;
  const node = String(reason?.display_node || reason?.node_id || reason?.nodeId || reason?.node || "");
  const type = String(reason?.exception_type || "");
  const error = String(reason?.exception_message || response?.errorMessage || "");
  const combined = type + " " + error;
  let detail;
  if (/outofmemory|out of memory|insufficient vram|cuda_error_out_of_memory/i.test(combined)) detail = "Memória da GPU insuficiente no RunningHub.";
  else if (/timed? ?out|deadline exceeded|execution timeout/i.test(combined)) detail = "O RunningHub atingiu o limite de tempo da execução.";
  else if (/content.policy|moderation|safety.filter|prohibited.content/i.test(combined)) detail = "O RunningHub bloqueou a entrada pelo filtro de conteúdo.";
  else if (/ffmpeg|invalid video|could not decode|invalid data found/i.test(combined)) detail = "O RunningHub encontrou um erro ao processar a mídia.";
  else if (/(?:^|\b)(?:FileNotFoundError|MissingModelError)(?:$|\b)/.test(type)) detail = "Um arquivo necessário ao workflow não foi encontrado no RunningHub.";
  else if (/^(?:[a-zA-Z][a-zA-Z0-9_]{1,40}\.)?[A-Za-z][A-Za-z0-9_]{1,40}(?:Error|Exception)$/.test(type)) {
    detail = "O RunningHub relatou " + type + ".";
  }
  const nodeLabel = /^\d{1,20}$/.test(node) ? " Nó " + node + "." : "";
  return detail || nodeLabel ? (detail || GENERIC_FAILURE) + nodeLabel : null;
}

async function genjutsuV2Status(token,taskId,fetcher) {
  const response = await runningHub(token,"/openapi/v2/query",{ taskId },fetcher).catch(() => null);
  if (response?.taskId && String(response.taskId) !== taskId) return null;
  return response;
}

export async function enrichGenjutsuFailures({ db,key,fetcher = fetch }) {
  // A read-only audit for the most recent confirmed 433 receipt; no create/retry.
  const [auditJob] = await db.query(
    `select id from public.production_jobs where status='failed' and hidden_at is null
       and meta->>'neon_genjutsu'='true' and runninghub_task_id is null
       and meta->'runninghub_dispatch_diagnostic'->>'provider_code'='433' and meta->>'workflow_id' is distinct from '2137936995351973889'
       and not (meta ? 'runninghub_graph_audit') order by updated_at desc limit 1`);
  if(auditJob){
    const auditKey=await key();
    if(auditKey){
      const graph=await runningHub(auditKey,"/api/openapi/getJsonApiFormat",{workflowId:GENJUTSU_WORKFLOW_ID},fetcher).catch(()=>null);
      const audit=Number(graph?.code)===0?auditGenjutsuGraph(graph):{state:"provider_unavailable"};
      await db.query(`update public.production_jobs set meta=meta||jsonb_build_object('runninghub_graph_audit',$2::jsonb)
        where id=$1::uuid and status='failed' and runninghub_task_id is null and not (meta ? 'runninghub_graph_audit')`,
        [auditJob.id,JSON.stringify(audit)]);
    }
  }

  const jobs = await db.query(
    `select id,runninghub_task_id from public.production_jobs
     where status='failed' and hidden_at is null and (meta->>'neon_genjutsu'='true' or meta->>'neon_motion_v7'='true') and meta->>'provider_status'='FAILED'
       and last_error=$1 and runninghub_task_id is not null and completed_at>now()-interval '12 hours'
       and coalesce((meta->>'neon_failure_checked_at')::timestamptz,'-infinity')<now()-interval '30 minutes'
     order by completed_at desc,id limit 2`,[GENERIC_FAILURE]
  );
  if (!jobs.length) return;
  const token = await key();
  if (!token) return;
  await Promise.all(jobs.map(async job => {
    const taskId = job.runninghub_task_id;
    const outputs = await runningHub(token,"/task/openapi/outputs",{ taskId },fetcher).catch(() => null);
    let detail = genjutsuFailureDetail(outputs);
    if (!detail) detail = genjutsuFailureDetail(await genjutsuV2Status(token,taskId,fetcher));
    await db.query(
      `update public.production_jobs set last_error=coalesce($3::text,last_error),
          meta=meta||jsonb_build_object('neon_failure_checked_at',now())
       where id=$1::uuid and runninghub_task_id=$2 and status='failed' and last_error=$4`,
      [job.id,taskId,detail,GENERIC_FAILURE]
    );
  }));
}

export async function advanceGenjutsuQueue(deps) {
  const current = await tickGenjutsu(deps);
  const terminal = ["ready","failed","canceled","cancelled"].includes(current.state);
  return { ...current,next:terminal ? await tickGenjutsu(deps) : null };
}

export async function tickGenjutsu(deps) {
  const { db } = deps;
  const lease = "neon-genjutsu-" + crypto.randomUUID();
  // Only jobs registered through the Neon upload are eligible. Historical jobs keep their state.
  const [job] = await db.query(
    `with candidate as (
       select id from public.production_jobs
       where hidden_at is null and (meta->>'neon_motion_v7'='true' or (
           meta->>'neon_genjutsu'='true' and not exists (
             select 1 from public.app_settings s where s.key='genjutsu_queue_config' and s.value->>'paused'='true'
           )
         ))
         and status in ('motion_waiting','uploading','queued','running')
       order by (status in ('uploading','queued','running')) desc,
         (meta->>'neon_motion_v7' is not distinct from 'true') desc,
         queue_priority_at desc nulls last,created_at,id
       limit 1
     )
     update public.production_jobs j set locked_by=$1,locked_at=now(),updated_at=now()
     from candidate where j.id=candidate.id and j.hidden_at is null and j.next_attempt_at<=now()
       and j.status in ('motion_waiting','uploading','queued','running')
       and (j.locked_at is null or j.locked_at<now()-interval '10 minutes')
     returning j.*`,[lease]
  );
  if (!job) return { state:"idle" };
  let outcome;
  try {
    outcome = await processJob(deps,job,lease);
    await db.query(
      `update public.production_jobs set locked_by=null,locked_at=null,
        next_attempt_at=greatest(now(),coalesce($3::timestamptz,now())),updated_at=now()
       where id=$1::uuid and locked_by=$2`,[job.id,lease,outcome.retryAt || null]
    );
  } catch (error) {
    if (isTransientNeonError(error)) {
      await db.query(
        "update public.production_jobs set locked_by=null,locked_at=null where id=$1::uuid and locked_by=$2",
        [job.id,lease]
      ).catch(() => {});
      throw error;
    }
    const pending = ["pass_yield","quota_waiting","provider_waiting"].includes(error?.code);
    const confirmedTask = !!job.runninghub_task_id;
    const uncertain = !!job.meta?.pipeline_dispatch_intent && !confirmedTask;
    const code = /^[a-z0-9_]{4,60}$/.test(error?.code || error?.message || "")
      ? error.code || error.message : "genjutsu_processing_failed";
    const unavailable = ["runninghub_unavailable","runninghub_key_missing","gemini_api_key_missing"].includes(code);
    await db.query(
      `update public.production_jobs set locked_by=null,locked_at=null,next_attempt_at=greatest(now()+interval '2 minutes',coalesce($6::timestamptz,now())),
         status=case when $3 then status else 'failed' end,
         last_error=case when $4 then null else $5 end,updated_at=now()
       where id=$1::uuid and locked_by=$2`,
      [job.id,lease,confirmedTask || pending || (unavailable && !uncertain),pending,
       uncertain ? "runninghub_dispatch_unconfirmed" : code,job.meta.genjutsu_prompt?.retryAt || null]
    );
    outcome = { state:uncertain ? "dispatch_unconfirmed" : pending ? "prompt_pending" : "worker_error",error:code };
  }
  return { job_id:job.id,...outcome };
}

export async function retryGenjutsu({ db },userId,id) {
  if (!uuid.test(id)) return bad(400,"job_id_invalid","O identificador deste vídeo é inválido.");
  const [job] = await db.query(
    `select p.id,p.locked_by
       from public.face_swap_jobs f
       join public.production_jobs p on p.id=f.production_job_id and p.user_id=f.user_id
      where f.id=$1::uuid and f.user_id=$2::uuid and f.hidden_at is null and p.hidden_at is null
        and f.meta->'video_workflow'->>'key'='genjutsu' and p.meta->>'neon_genjutsu'='true'
        and (f.meta->>'neon_genjutsu'='true'
             or f.meta @> '{"neon_photo":true,"source":"face_swap_natural"}')`,[id,userId]
  );
  if (!job) return bad(404,"job_not_found","Este vídeo não está mais disponível na fila.");
  if (job.locked_by) return bad(409,"genjutsu_worker_busy","Aguarde a verificação atual do servidor.");
  const [updated] = await db.query(
    `update public.production_jobs set status='motion_waiting',progress=0,runninghub_task_id=null,
       next_attempt_at=now(),started_at=null,completed_at=null,last_error=null,updated_at=now(),
       meta=(meta-'vyssea_results'-'vyssea_polls'-'pipeline_dispatch_intent'-'pipeline_dispatch_uncertain'-'provider_status'-'provider_status_task_id'
         -'runninghub_telemetry'-'neon_provider_failure'-'neon_failure_checked_at'-'neon_capture_file'-'neon_capture_cancel_task_id'-'provider_queue_waiting'
         - case when meta->'genjutsu_prompt'->>'status'='failed' then 'genjutsu_prompt' else '' end)
         || jsonb_build_object('previous_runninghub_task_id',runninghub_task_id)
     where id=$1::uuid and user_id=$2::uuid and hidden_at is null and status='failed' and locked_by is null
       and result_video_id is null and result_storage_path is null
       and coalesce(meta->>'pipeline_dispatch_uncertain','false')='false'
       and (runninghub_task_id is null or meta->>'provider_status'='FAILED')
       and (meta->'genjutsu_prompt'->>'status' is distinct from 'generating')
       and exists(select 1 from public.face_swap_jobs f where f.id=$3::uuid and f.user_id=$2::uuid
                  and f.production_job_id=$1::uuid and f.hidden_at is null)
     returning id`,[job.id,userId,id]
  );
  return updated ? result(200,{ ok:true }) : bad(409,"genjutsu_retry_not_confirmed","Só é possível repetir uma tarefa com falha confirmada e sem vídeo salvo.");
}

export async function linkFaceSwapGenjutsu(db,job,lease,image) {
  const meta = {
    neon_genjutsu:true,workflow_key:"genjutsu",workflow_id:job.meta.video_workflow?.workflowId===VYSSEA ? VYSSEA : GENJUTSU_WORKFLOW_ID,image_pipeline_version:"2",
    source_duration_seconds:job.meta.source_duration_seconds,
    character_id:job.meta.character_id,character_name:job.meta.character_name
  };
  const [linked] = await db.query(
    `with parent as (
        select id,user_id,original_storage_path,original_file_name,original_mime_type,original_size_bytes,meta
        from public.face_swap_jobs where id=$1::uuid and locked_by=$2 and hidden_at is null
          and runninghub_task_id is not null and production_job_id is null
          and meta->>'source'='face_swap_natural' and meta->'video_workflow'->>'key'='genjutsu'
        for update
      ), child as (
        insert into public.production_jobs(id,user_id,storage_provider,original_storage_path,original_file_name,
          original_mime_type,original_size_bytes,frame_storage_path,frame_file_name,frame_mime_type,frame_size_bytes,
          status,max_attempts,meta)
        select id,user_id,'r2',original_storage_path,original_file_name,original_mime_type,original_size_bytes,
               $3,$4,$5,$6,'motion_waiting',3,
               case when meta->>'neon_motion_v7'='true' then ($7::jsonb-'neon_genjutsu')||$8::jsonb
                    else $7::jsonb end from parent
        returning id
      )
      update public.face_swap_jobs f set production_job_id=child.id,status='ready',progress=100,updated_at=now(),
        completed_at=now(),last_error=null,result_storage_path=$3,result_file_name=$4,result_mime_type=$5,result_size_bytes=$6,
        meta=(case when f.meta->>'neon_motion_v7'='true' then jsonb_set(f.meta,'{video_workflow}',$9::jsonb) else f.meta end)
             ||jsonb_build_object('stage','control_motion','pipeline_status','CONTROL_MOTION_WAITING','provider_status','SUCCESS',
                              'face_swap_result',jsonb_build_object('path',$3::text,'mime',$5::text,'size',$6::bigint))
      from child where f.id=child.id returning f.id`,
    [job.id,lease,image.path,image.name,image.mime,image.size,JSON.stringify(meta),JSON.stringify({
      neon_motion_v7:true,workflow_key:motionV7.key,workflow_id:motionV7.workflowId
    }),JSON.stringify(motionV7)]
  );
  if (!linked) throw new Error("O resultado do Face Swap foi salvo. Não foi possível confirmar a próxima etapa do GENJUTSU.");
}

