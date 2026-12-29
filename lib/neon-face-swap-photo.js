import { VYSSEA } from "./vyssea.js";
import { createHash, randomUUID } from "node:crypto";
import { fixedModels, linkFaceSwapGenjutsu } from "./neon-genjutsu.js";
import { savedSheets, readSavedSheet } from "./neon-character-sheets.js";

const MAX_IMAGE = 10 * 1024 * 1024;
const FORMATS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
async function photoCharacters(includeVideo=false) {
  const { PIPELINE_CHARACTERS } = await import("../supabase/functions/_shared/image-pipeline-characters.ts");
  return PIPELINE_CHARACTERS.filter(item => ["jujuh", "sahry_japah"].includes(item.id) || (includeVideo && item.id === "sahry_gravida"));
}
export const FACE_SWAP_WORKFLOW_ID = "2111452526003380225";
const outputHost = new Set(["rh-images.xiaoyaoyou.com", "rh-hk-images.xiaoyaoyou.com"]);
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const error = (status, message) => ({ status, body: { error: message } });
const ok = body => ({ status: 200, body: { ok: true, ...body } });

function input(file) {
  return file && FORMATS[file.type] && Number.isSafeInteger(file.size) && file.size > 0 && file.size <= MAX_IMAGE
    ? { name: String(file.name || "foto").slice(0, 200), type: file.type, size: file.size } : null;
}

export async function neonPhotoCharacters() {
  return (await photoCharacters()).map(({ id, name }) => ({ id, name }));
}

function usableFixedPhoto(photo,userId) {
  return photo?.storage_path?.startsWith(userId+"/") && FORMATS[photo.mime_type] &&
    Number.isSafeInteger(Number(photo.size_bytes)) && Number(photo.size_bytes)>0 && Number(photo.size_bytes)<=MAX_IMAGE;
}

export async function neonPhotoOptions({db,storage,sign},userId) {
  const [characters,fixed] = await Promise.all([photoCharacters(),fixedModels(db,userId)]);
  const config = fixed.some(row=>usableFixedPhoto(row,userId)) ? await storage() : null;
  return characters.map(({id,name,base64,mime_type})=>{
    const pinned=fixed.find(row=>row.model_key===id);
    if (pinned) return {
      id,name,photo_id:pinned.id,
      preview_url:usableFixedPhoto(pinned,userId)?sign(config,"GET",pinned.storage_path,3600):null
    };
    return {id,name,photo_id:null,preview_url:"data:"+mime_type+";base64,"+base64};
  });
}

async function fixedImage({sign,fetcher},config,pinned,userId) {
  if (!usableFixedPhoto(pinned,userId)) throw new Error("A foto fixa está indisponível.");
  const image = await readImage(await fetcher(sign(config,"GET",pinned.storage_path,300),{
    redirect:"error",signal:AbortSignal.timeout(10000)
  }));
  if (image.bytes.length!==Number(pinned.size_bytes) || image.type!==pinned.mime_type) {
    throw new Error("O arquivo da foto fixa não corresponde à referência salva.");
  }
  return image;
}

export async function photoTicket(deps, userId, body) {
  const { db, storage, sign, fetcher = fetch } = deps;
  const videoMode = body.source === "face_swap_natural";
  const id = String(body.job_id || "");
  if (!idPattern.test(id)) return error(400, "Job de foto inválido.");
  let character = body.character_id === "custom" ? null : (await photoCharacters(videoMode)).find(item => item.id === body.character_id);
  let sheet = null;
  if (body.sheet_id) {
    if (!idPattern.test(body.sheet_id) || (!character && body.character_id !== "luma")) return error(400,"Folha inválida.");
    [sheet] = await savedSheets(db,userId,body.character_id,body.sheet_id);
    if (!sheet) return error(409,"A folha selecionada não está disponível. Escolha novamente.");
    if(body.character_id==="luma"&&sheet.label==="Luma — Folha manual")return error(400,"A folha manual da Luma segue direto ao GENJUTSU. Use a folha automática para Face Swap.");
    if (body.character_id === "luma") character = { id:"luma",name:"Luma" };
  }
  if (body.character_id === "luma" && !sheet) return error(400,"Cadastre e selecione uma folha da Luma.");
  const video = videoMode ? body.original : null;
  if(videoMode && body.duration_seconds>15)return error(400,"O VYSSEA aceita vídeos de até 15 segundos.");
  if (videoMode && (!character || body.workflow_key !== "genjutsu" ||
      !["video/mp4","video/webm","video/quicktime"].includes(video?.type) ||
      !Number.isSafeInteger(video.size) || video.size <= 0 || video.size > 30*1024*1024 ||
      !Number.isFinite(body.duration_seconds) || body.duration_seconds <= 0)) {
    return error(400,"Escolha uma modelo e o GENJUTSU. Use vídeo MP4, WebM ou MOV de até 30 MiB.");
  }
  const pinned = character && !sheet ? (await fixedModels(db,userId)).find(row=>row.model_key===character.id) : null;
  if (pinned && !usableFixedPhoto(pinned,userId)) return error(409,"A foto fixa está indisponível.");
  if (body.photo_id && body.photo_id!==pinned?.id) return error(409,"A foto fixa mudou. Atualize a página e selecione a modelo novamente.");
  const model = sheet ? { name:sheet.label+"."+FORMATS[sheet.mime_type],type:sheet.mime_type,size:Number(sheet.size_bytes) }
    : pinned ? { name:character.name+"."+FORMATS[pinned.mime_type],type:pinned.mime_type,size:Number(pinned.size_bytes) }
    : character ? { name: character.file_name, type: character.mime_type, size: character.size_bytes }
    : body.character_id === "custom" ? input(body.original) : null;
  const target = input(body.reference);
  if (!model || !target) return error(400, "Envie a foto da modelo e a foto alvo em JPG, PNG ou WebP de até 10 MB.");

  const prefix = userId + "/face-swap-inputs/neon-photo/" + id + "/";
  const modelPath = prefix + "model." + FORMATS[model.type];
  const originalPath = videoMode ? prefix + "video" : modelPath;
  const originalFile = videoMode ? {name:String(video.name||"Vídeo").slice(0,200),type:video.type,size:video.size} : model;
  const targetPath = prefix + "target." + FORMATS[target.type];
  const meta = {
    neon_photo: true, pipeline_version: 2, source: videoMode ? "face_swap_natural" : "face_swap_photo",
    stage: "upload", pipeline_status: "UPLOADING",
    character_id: body.character_id, character_name: character?.name || "Modelo personalizada",
    ...((pinned||sheet) ? { fixed_photo_id:(sheet||pinned).id } : {}),
    ...(sheet ? { character_sheet_id:sheet.id,character_sheet_label:sheet.label,character_sheet_sha256:sheet.sha256 } : {}),
    ...(videoMode ? { video_workflow:{key:"genjutsu",workflowId:VYSSEA}, source_duration_seconds:body.duration_seconds,
      model_storage_path:modelPath, model_size_bytes:model.size } : {})
  };
  await db`
    insert into public.face_swap_jobs (id,user_id,storage_provider,original_storage_path,original_file_name,
      original_mime_type,original_size_bytes,frame_storage_path,frame_file_name,frame_mime_type,frame_size_bytes,
      status,auto_send,max_attempts,meta)
    values (${id}::uuid,${userId}::uuid,'r2',${originalPath},${originalFile.name},${originalFile.type},${originalFile.size},
      ${targetPath},${target.name},${target.type},${target.size},'cancelled',false,1,${JSON.stringify(meta)}::jsonb)
    on conflict (id) do nothing
  `;
  const [job] = await db`
    select original_storage_path,frame_storage_path,original_size_bytes,frame_size_bytes,meta
    from public.face_swap_jobs where id=${id}::uuid and user_id=${userId}::uuid and hidden_at is null
  `;
  if (!job?.meta?.neon_photo || job.meta.source !== meta.source || job.meta.character_id !== body.character_id ||
      (job.meta.fixed_photo_id || null)!==(sheet?.id || pinned?.id || null) ||
      (job.meta.character_sheet_id || null)!==(sheet?.id || null) ||
      (job.meta.character_sheet_sha256 || null)!==(sheet?.sha256 || null) ||
      job.original_storage_path !== originalPath || job.frame_storage_path !== targetPath ||
      Number(job.original_size_bytes) !== originalFile.size || Number(job.frame_size_bytes) !== target.size ||
      (videoMode && (job.meta.model_storage_path !== modelPath || job.meta.model_size_bytes !== model.size ||
        job.meta.source_duration_seconds !== body.duration_seconds))) {
    return error(409, "A foto ou modelo deste envio mudou. Selecione os arquivos novamente.");
  }
  if (job.meta.stage !== "upload") return ok({ job_id: id, registered: true });
  const config = await storage();
  if (character) {
    let bytes;
    try {
      bytes = sheet ? await readSavedSheet({sign,fetcher},config,sheet,userId) : pinned ? (await fixedImage({sign,fetcher},config,pinned,userId)).bytes : Buffer.from(character.base64,"base64");
    } catch {
      return error(503,"Não consegui abrir a foto fixa salva. Tente novamente.");
    }
    if (!sheet && !pinned && createHash("sha256").update(bytes).digest("hex") !== character.sha256) throw new Error("face_swap_model_hash_mismatch");
    const uploaded = await fetcher(sign(config, "PUT", modelPath, 300), {
      method: "PUT", headers: { "Content-Type": model.type }, body: bytes, signal: AbortSignal.timeout(10000)
    });
    if (!uploaded.ok) return error(503, "Não consegui preparar a folha salva. Tente novamente.");
  }
  return ok({ job_id: id, model_selected: !!character, same_input: false,
    ...(!character || videoMode ? { original: { path: originalPath,
      upload_url: sign(config,"PUT",originalPath,900),content_type:originalFile.type,provider:"r2" } } : {}),
    reference: { path: targetPath, upload_url: sign(config, "PUT", targetPath, 900), content_type: target.type }
  });
}

export async function completePhoto({ db, storage, verify }, userId, id) {
  if (!idPattern.test(id)) return error(400, "Job de foto inválido.");
  const [job] = await db`
    select id,original_storage_path,frame_storage_path,original_size_bytes,frame_size_bytes,meta from public.face_swap_jobs
    where id=${id}::uuid and user_id=${userId}::uuid and hidden_at is null and meta @> '{"neon_photo":true}'
  `;
  if (!job) return error(404, "Envio de foto não encontrado.");
  if (job.meta.stage !== "upload") return ok({job_id:id});
  const config = await storage();
  try {
    const files = [[job.original_storage_path,job.original_size_bytes],[job.frame_storage_path,job.frame_size_bytes]];
    if (job.meta.model_storage_path) files.push([job.meta.model_storage_path,job.meta.model_size_bytes]);
    await Promise.all(files.map(([path,size])=>verify(config,path,Number(size))));
  } catch {
    return error(409, "O armazenamento ainda não confirmou as duas fotos. Tente confirmar novamente.");
  }
  await db`
    update public.face_swap_jobs set status='waiting', next_attempt_at=now(), updated_at=now(),
      meta=meta || '{"stage":"face_swap","pipeline_status":"UPLOADED"}'::jsonb
    where id=${id}::uuid and user_id=${userId}::uuid and hidden_at is null and meta->>'stage'='upload'
  `;
  return ok({job_id:id});
}

async function readImage(response) {
  const type = response.headers.get("content-type")?.split(";")[0];
  if (!response.ok || !FORMATS[type] || !response.body || Number(response.headers.get("content-length")) > MAX_IMAGE) {
    throw new Error("O resultado ainda não está disponível no provedor.");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_IMAGE) {
      await reader.cancel();
      throw new Error("A imagem final excede 10 MB.");
    }
    chunks.push(Buffer.from(value));
  }
  if (!total) throw new Error("A imagem final ainda não está disponível.");
  return { type, bytes: Buffer.concat(chunks, total) };
}

async function faceSwapCapacity(key,fetcher) {
  try {
    const response = await fetcher("https://www.runninghub.ai/openapi/v2/queue/status",{
      headers:{ Authorization:"Bearer "+key },redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const { concurrentLimit,totalCurrentTasks } = payload.data || {};
    if (Number(payload.code)!==0 || concurrentLimit==null || totalCurrentTasks==null ||
        !Number.isSafeInteger(Number(concurrentLimit)) || Number(concurrentLimit)<1 ||
        !Number.isSafeInteger(Number(totalCurrentTasks)) || Number(totalCurrentTasks)<0) return null;
    return { limit:Number(concurrentLimit),occupied:Number(totalCurrentTasks) };
  } catch {
    return null;
  }
}

export async function advancePhoto({ db, storage, sign, key, faceSwapKey = async () => null, fetcher = fetch }, userId) {
  const worker = randomUUID();
  const [job] = await db`
    with gate as materialized (select pg_try_advisory_xact_lock(hashtext('cloudent-neon-photo-dispatch')::bigint) allowed),
    candidate as (
      select j.id from public.face_swap_jobs j cross join gate
      where gate.allowed and j.user_id=${userId}::uuid and j.hidden_at is null and j.meta @> '{"neon_photo":true}'
        and j.status in ('waiting','uploading','queued','running') and j.next_attempt_at <= now()
        and (j.locked_at is null or j.locked_at < now()-interval '2 minutes')
        and (j.runninghub_task_id is not null or j.status='uploading' or not exists (
          select 1 from public.face_swap_jobs a where a.meta @> '{"neon_photo":true}' and a.hidden_at is null
          and a.status in ('uploading','queued','running')
        ))
      order by (j.runninghub_task_id is not null) desc,j.created_at
      for update of j skip locked limit 1
    )
    update public.face_swap_jobs j set locked_by=${worker},locked_at=now(),
      status=case when j.runninghub_task_id is null and j.status='waiting' then 'uploading' else j.status end
    from candidate c where j.id=c.id returning j.*
  `;
  if (!job) return;
  const update = (values, cooldown = 8) => db.query(
    "update public.face_swap_jobs f set status=s.status, progress=s.progress, runninghub_task_id=s.runninghub_task_id," +
    "meta=s.meta, last_error=s.last_error, started_at=s.started_at, completed_at=s.completed_at," +
    "result_storage_path=s.result_storage_path, result_mime_type=s.result_mime_type, result_file_name=s.result_file_name," +
    "result_size_bytes=s.result_size_bytes, next_attempt_at=now()+make_interval(secs => $4::int), updated_at=now()" +
    " from jsonb_populate_record(null::public.face_swap_jobs,$3::jsonb) s where f.id=$1::uuid and f.locked_by=$2",
    [job.id,worker,JSON.stringify({...job,...values}),cooldown]
  );
  const fail = (message, uncertain = false) => update({status:"failed",last_error:message,
    meta:{...job.meta,pipeline_status:"FACE_SWAP_FAILED",error_stage:"face_swap",dispatch_uncertain:uncertain}});
  let attempted = false;
  try {
    const savedCredential = job.meta.runninghub_credential ||
      (job.runninghub_task_id || job.meta.dispatch_intent ? "shared" : null);
    const dedicated = savedCredential === "shared" ? null : await faceSwapKey();
    const credential = savedCredential || (dedicated ? "face_swap" : "shared");
    const apiKey = credential === "face_swap" ? dedicated : await key();
    if (!apiKey && credential === "face_swap") {
      return await update({last_error:"A chave exclusiva do Face Swap está indisponível."});
    }
    if (!apiKey) return await fail("A chave do RunningHub está indisponível no Supabase.");
    const provider = async (path, args) => {
      const response = await fetcher("https://www.runninghub.ai/task/openapi/" + path, {
        method:"POST",headers:{Authorization:"Bearer "+apiKey,"Content-Type":"application/json"},
        body:JSON.stringify({...args,apiKey}),signal:AbortSignal.timeout(12000)
      });
      return {ok:response.ok,body:await response.json().catch(()=>null)};
    };
    if (!job.runninghub_task_id) {
      if (job.meta.dispatch_intent) return await fail("O envio ao RunningHub ficou sem confirmação. Não gere novamente até conferir a tarefa.",true);
      const config = await storage();
      let model;
      if (!job.meta.model_storage_path && !job.meta.fixed_photo_id && !job.meta.character_sheet_id && ["jujuh","sahry_japah"].includes(job.meta.character_id)) {
        // Repair work already queued before the app used the saved reference, before any provider submission.
        const pinned = (await fixedModels(db,userId)).find(row=>row.model_key===job.meta.character_id);
        if (pinned) {
          model = await fixedImage({sign,fetcher},config,pinned,userId);
          const name = "modelo-fixa."+FORMATS[model.type];
          const path = userId+"/face-swap-inputs/neon-photo/"+job.id+"/"+name;
          const saved = await fetcher(sign(config,"PUT",path,300),{
            method:"PUT",headers:{"Content-Type":model.type},body:model.bytes,signal:AbortSignal.timeout(10000)
          });
          if (!saved.ok) throw new Error("Não consegui preparar a foto fixa para este trabalho.");
          const rows = await db`
            update public.face_swap_jobs set original_storage_path=${path},original_mime_type=${model.type},
              original_size_bytes=${model.bytes.length},original_file_name=${name},
              meta=meta||jsonb_build_object('fixed_photo_id',${pinned.id}::text)
            where id=${job.id}::uuid and locked_by=${worker} and runninghub_task_id is null
              and meta->>'dispatch_intent' is null returning meta
          `;
          if (!rows.length) return;
          job.meta = rows[0].meta;
        }
      }
      model ||= await readImage(await fetcher(sign(config,"GET",job.meta.model_storage_path || job.original_storage_path,300),{signal:AbortSignal.timeout(10000)}));
      const modelForm = new FormData();
      modelForm.append("apiKey",apiKey);
      modelForm.append("file",new Blob([model.bytes],{type:model.type}),"modelo."+FORMATS[model.type]);
      modelForm.append("fileType","input");
      const uploaded = await fetcher("https://www.runninghub.ai/task/openapi/upload",{
        method:"POST",headers:{Authorization:"Bearer "+apiKey},body:modelForm,signal:AbortSignal.timeout(12000)
      });
      const upload = await uploaded.json().catch(()=>null);
      if (!uploaded.ok || Number(upload?.code)!==0 || typeof upload.data?.fileName!=="string" || !upload.data.fileName) {
        throw new Error("O RunningHub ainda não confirmou o envio da foto da modelo.");
      }
      const meta = {...job.meta,runninghub_credential:credential,provider_queue_waiting:false,
        dispatch_intent:randomUUID(),pipeline_status:"FACE_SWAP_SUBMITTING"};
      await update({status:"uploading",meta});
      attempted = true;
      const reply = await provider("create",{workflowId:FACE_SWAP_WORKFLOW_ID,nodeInfoList:[
        {nodeId:"23",fieldName:"image",fieldValue:upload.data.fileName},
        {nodeId:"17",fieldName:"image",fieldValue:sign(config,"GET",job.frame_storage_path,3600)}
      ],addMetadata:true});
      const task = String(reply.body?.data?.taskId || "");
      if (reply.ok && Number(reply.body?.code)===0 && /^\d{5,30}$/.test(task)) {
        return await update({status:"queued",runninghub_task_id:task,progress:15,last_error:null,
          meta:{...meta,provider_status:"QUEUED",pipeline_status:"FACE_SWAP_QUEUED"}});
      }
      const reason = String(reply.body?.msg || reply.body?.message || "").trim().toUpperCase();
      if (!task && Number(reply.body?.code)!==0 && ([421,814].includes(Number(reply.body?.code)) ||
          ["TASK_QUEUE_MAXED","PERSONAL_QUEUE_COUNT_LIMIT"].includes(reason))) {
        await update({status:"waiting",last_error:null,meta:{...job.meta,provider_queue_waiting:true}},30);
        const capacity = await faceSwapCapacity(apiKey,fetcher);
        return { state:"provider_capacity",credential,capacity };
      }
      return await fail("O RunningHub não confirmou a criação. Confira as tarefas no provedor antes de repetir.",true);
    }
    const reply = await provider("outputs",{taskId:job.runninghub_task_id});
    if (Number(reply.body?.code)===805) return await fail("O RunningHub informou uma falha na geração da foto.");
    const assets = Number(reply.body?.code)===0 && Array.isArray(reply.body?.data) ? reply.body.data : [];
    const output = assets.find(item=>String(item.nodeId ?? item.node_id ?? item.nodeInfoId ?? item.nodeInfo?.nodeId ?? "")==="240");
    if (output) {
      const address = new URL(output.fileUrl || output.url);
      if (address.protocol!=="https:" || address.username || address.password || address.port || !outputHost.has(address.hostname)) throw new Error("Endereço da imagem final não reconhecido.");
      const image = await readImage(await fetcher(address,{redirect:"error",signal:AbortSignal.timeout(12000)}));
      const path = userId+"/face-swap-inputs/neon-photo/"+job.id+"/result."+FORMATS[image.type];
      const config = await storage();
      const saved = await fetcher(sign(config,"PUT",path,300),{method:"PUT",headers:{"Content-Type":image.type},body:image.bytes,signal:AbortSignal.timeout(10000)});
      if (!saved.ok) throw new Error("O Backblaze ainda não confirmou a gravação da imagem final.");
      if (job.meta.source === "face_swap_natural" && job.meta.video_workflow?.key === "genjutsu") {
        await linkFaceSwapGenjutsu(db,job,worker,{
          path,mime:image.type,size:image.bytes.length,name:"face-swap."+FORMATS[image.type]
        });
        return;
      }
      return await update({status:"ready",progress:100,completed_at:new Date().toISOString(),
        result_storage_path:path,result_mime_type:image.type,result_file_name:"face-swap."+FORMATS[image.type],
        result_size_bytes:image.bytes.length,last_error:null,meta:{...job.meta,pipeline_status:"COMPLETED",provider_status:"SUCCESS"}});
    }
    if (assets.length) throw new Error("A saída #240 ainda não foi localizada. A tarefa do RunningHub foi preservada.");
    const latest = await provider("status",{taskId:job.runninghub_task_id});
    const status = Number(latest.body?.code)===0 ? String(latest.body.data?.status || latest.body.data || "").toUpperCase() : "";
    if (["FAILED","CANCELLED","CANCELED"].includes(status)) return await fail("O RunningHub encerrou a tarefa sem gerar uma imagem.");
    if (status==="RUNNING") return await update({status:"running",progress:45,last_error:null,
      started_at:job.started_at||new Date().toISOString(),meta:{...job.meta,provider_status:status,pipeline_status:"FACE_SWAP_RUNNING"}});
    await update({last_error:null});
  } catch (e) {
    if (attempted) await fail("A resposta de criação do RunningHub foi interrompida. Não repita a geração sem conferir a tarefa.",true);
    else await update({last_error:e instanceof Error ? e.message : "A consulta ao RunningHub falhou."});
  } finally {
    await db`update public.face_swap_jobs set locked_at=null,locked_by=null where id=${job.id}::uuid and locked_by=${worker}`;
  }
}

