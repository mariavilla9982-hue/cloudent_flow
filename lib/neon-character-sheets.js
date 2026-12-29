import { createHash, randomUUID } from "node:crypto";

const names = {jujuh:"Jujuh",sahry_japah:"Sahry japah",sahry_gravida:"Sahry grávida",luma:"Luma"};
const formats = {"image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIMIT=10*1024*1024;
const fail=(status,error)=>({status,body:{error}});
const ok=body=>({status:200,body:{ok:true,...body}});
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const staging=row=>row.storage_path.replace(/\/sheet\./,"/pending.");
const owns=(row,userId)=>row?.storage_path?.startsWith(userId+"/character-sheets/"+row.id+"/") && formats[row.mime_type] &&
 Number(row.size_bytes)>0 && Number(row.size_bytes)<=LIMIT;
export async function savedSheets(db,userId,characterId,id=null) {
  const rows=await db.query(
    "select id,character_key,label,mime_type,size_bytes,storage_path,sha256 from public.neon_character_sheets where user_id=$1::uuid and confirmed_at is not null and archived_at is null and ($2::text is null or character_key=$2) and ($3::uuid is null or id=$3) order by created_at,id",
    [userId,characterId||null,id]);
  return rows.filter(row=>owns(row,userId));
}
export async function sheetOptions({db,storage,sign},userId) {
  const rows=await savedSheets(db,userId,null);
  if(!rows.length)return [];
  const config=await storage();
  return rows.map(row=>({id:row.id,character_id:row.character_key,label:row.label,
    preview_url:sign(config,"GET",row.storage_path,900)}));
}
async function readSheet(fetcher, url, row) {
  const response=await fetcher(url,{redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!response.ok || !response.body || response.headers.get("content-type")?.split(";")[0]!==row.mime_type ||
    Number(response.headers.get("content-length"))>LIMIT)throw new Error("Imagem indisponível.");
  const reader=response.body.getReader();const chunks=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;
    if(size>LIMIT||size>Number(row.size_bytes)){await reader.cancel();throw new Error("Tamanho de imagem inválido.");}
    chunks.push(Buffer.from(value));}
  const bytes=Buffer.concat(chunks);
  const valid=row.mime_type==="image/jpeg"?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:
    row.mime_type==="image/png"?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
    bytes.subarray(0,4).toString()==="RIFF"&&bytes.subarray(8,12).toString()==="WEBP";
  if(!valid||size!==Number(row.size_bytes))throw new Error("Imagem inválida ou incompleta.");
  return bytes;
}
export async function readSavedSheet({sign,fetcher=fetch},config,row,userId){
  if(!owns(row,userId))throw new Error("Folha indisponível.");
  const bytes=await readSheet(fetcher,sign(config,"GET",row.storage_path,300),row);
  if(hash(bytes)!==row.sha256)throw new Error("A folha mudou. Selecione novamente.");
  return bytes;
}
export async function sheetAction({db,storage,sign,verify,fetcher=fetch},userId,action,body){
  if(action==="character-sheet-ticket"){
    const {character_id:key,file,replaces_id:replace}=body;
    const label=String(body.label||"").trim();
    if(!Object.hasOwn(names,key)||!label||label.length>100||!formats[file?.type]||
      !Number.isSafeInteger(file.size)||file.size<1||file.size>LIMIT||
      (replace&&!uuid.test(replace)))return fail(400,"Escolha personagem, nome e uma imagem JPG, PNG ou WebP de até 10 MB.");
    if(replace&&!(await savedSheets(db,userId,key,replace)).length)return fail(404,"Folha original indisponível.");
    const id=randomUUID(),path=userId+"/character-sheets/"+id+"/sheet."+formats[file.type];
    const config=await storage();
    const inserted=await db.query(
      "insert into public.neon_character_sheets(id,user_id,character_key,label,mime_type,size_bytes,storage_path,replaces_id) select $1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8::uuid where (select count(*) from public.neon_character_sheets where user_id=$2::uuid and character_key=$3 and archived_at is null and (confirmed_at is not null or created_at>now()-interval '1 hour'))<20 returning id",
      [id,userId,key,label,file.type,file.size,path,replace||null]);
    if(!inserted.length)return fail(409,"Limite de 20 folhas por personagem atingido.");
    return ok({id,upload:{path:path.replace("/sheet.","/pending."),upload_url:sign(config,"PUT",path.replace("/sheet.","/pending."),900),content_type:file.type,provider:"r2"}});
  }
  const id=String(body.id||"");
  if(!uuid.test(id))return fail(400,"Folha inválida.");
  if(action==="character-sheet-delete"){
    const rows=await db.query("update public.neon_character_sheets set archived_at=now() where id=$1::uuid and user_id=$2::uuid and confirmed_at is not null and archived_at is null returning id",[id,userId]);
    return rows.length?ok({id}):fail(404,"Folha não encontrada.");
  }
  if(action!=="character-sheet-confirm")return fail(400,"Operação inválida.");
  const [row]=await db.query("select * from public.neon_character_sheets where id=$1::uuid and user_id=$2::uuid and archived_at is null",[id,userId]);
  if(!owns(row,userId))return fail(404,"Folha não encontrada.");
  if(row.confirmed_at)return ok({id});
  if(Date.now()-Date.parse(row.created_at)>60*60*1000)return fail(409,"Envio expirado. Envie a folha novamente.");
  const config=await storage();
  try{
    const bytes=await readSheet(fetcher,sign(config,"GET",staging(row),300),row);
    const digest=hash(bytes);
    const finalPath=row.storage_path.replace("/sheet.","/"+digest+".");
    const response=await fetcher(sign(config,"PUT",finalPath,300),{method:"PUT",headers:{"Content-Type":row.mime_type},body:bytes,redirect:"error",signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error("Falha ao salvar.");
    await verify(config,finalPath,Number(row.size_bytes));
    const result=await db.query(
      "with confirmed as (update public.neon_character_sheets set confirmed_at=now(),sha256=$3,storage_path=$4 where id=$1::uuid and user_id=$2::uuid and confirmed_at is null and archived_at is null returning id,replaces_id,character_key), archived as (update public.neon_character_sheets old set archived_at=now() from confirmed c where old.id=c.replaces_id and old.user_id=$2::uuid and old.character_key=c.character_key and old.archived_at is null returning old.id) select id from confirmed",
      [id,userId,digest,finalPath]);
    if(!result.length)return fail(409,"Confirme novamente o envio.");
    return ok({id});
  }catch{return fail(409,"Não consegui confirmar a imagem. Confira o arquivo e tente novamente.");}
}
