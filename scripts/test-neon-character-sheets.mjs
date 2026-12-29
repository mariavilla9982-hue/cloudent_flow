import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sheetAction,sheetOptions,readSavedSheet,savedSheets } from "../lib/neon-character-sheets.js";
import { photoTicket } from "../lib/neon-face-swap-photo.js";
const owner="50214ea0-b11e-4720-a083-28716bc903a0",other="50214ea0-b11e-4720-a083-28716bc903a1";
const bytes=Buffer.from([255,216,255,224,0,0,255,217]);
const rows=[],objects=new Map();let job;
const db=async(sql,...args)=>{
 const q=sql.join(" ");
 if(q.includes("insert into public.face_swap_jobs")){job={meta:JSON.parse(args.at(-1)),original_storage_path:args[2],original_size_bytes:args[5],frame_storage_path:args[6],frame_size_bytes:args[9]};return []}
 if(q.includes("select original_storage_path"))return [job];
 throw new Error(q);
};
db.query=async(q,args)=>{
 if(q.startsWith("insert into public.neon_character_sheets")){const [id,user_id,character_key,label,mime_type,size_bytes,storage_path,replaces_id]=args;rows.push({id,user_id,character_key,label,mime_type,size_bytes,storage_path,replaces_id,created_at:new Date()});return [{id}]}
 if(q.startsWith("select id,character_key"))return rows.filter(r=>r.user_id===args[0]&&r.confirmed_at&&!r.archived_at&&(!args[1]||r.character_key===args[1])&&(!args[2]||r.id===args[2]));
 if(q.startsWith("select *"))return rows.filter(r=>r.id===args[0]&&r.user_id===args[1]&&!r.archived_at);
 if(q.startsWith("with confirmed")){const r=rows.find(r=>r.id===args[0]&&r.user_id===args[1]&&!r.archived_at&&!r.confirmed_at);if(!r)return [];r.confirmed_at=new Date();r.sha256=args[2];r.storage_path=args[3];const old=rows.find(x=>x.id===r.replaces_id&&x.user_id===r.user_id&&x.character_key===r.character_key);if(old)old.archived_at=new Date();return [{id:r.id}]}
 if(q.startsWith("update public.neon_character_sheets")){const r=rows.find(r=>r.id===args[0]&&r.user_id===args[1]&&r.confirmed_at&&!r.archived_at);if(!r)return [];r.archived_at=new Date();return [{id:r.id}]}
 throw new Error("Unexpected query "+q);
};
const deps={db,storage:async()=>({}),sign:(_,method,path)=>path,verify:async(_,path,size)=>assert.equal(objects.get(path).length,size),fetcher:async(path,opts)=>{if(opts?.method==="PUT"){objects.set(path,Buffer.from(opts.body));return new Response(null,{status:200})}return objects.has(path)?new Response(objects.get(path),{headers:{"Content-Type":"image/jpeg"}}):new Response(null,{status:404})}};
const file={name:"sheet.jpg",type:"image/jpeg",size:bytes.length};
async function add(label,replace=null){
 const ticket=await sheetAction(deps,owner,"character-sheet-ticket",{character_id:"luma",label,file,replaces_id:replace});assert.equal(ticket.status,200);
 objects.set(ticket.body.upload.path,bytes);
 assert.equal((await sheetOptions(deps,owner)).some(x=>x.id===ticket.body.id),false);
 assert.equal((await sheetAction(deps,other,"character-sheet-confirm",{id:ticket.body.id})).status,404);
 assert.equal((await sheetAction(deps,owner,"character-sheet-confirm",{id:ticket.body.id})).status,200);
 return ticket.body.id;
}
const first=await add("Luma — Folha 01"),second=await add("Luma — Folha 02");
assert.equal((await sheetOptions(deps,owner)).length,2);
assert.equal((await sheetOptions(deps,other)).length,0);
assert.deepEqual(await readSavedSheet(deps,{},(await savedSheets(db,owner,"luma",first))[0],owner),bytes);
const photo=await photoTicket(deps,owner,{source:"face_swap_photo",job_id:"c0688f6a-c096-4b91-963e-1c98b1306b3d",character_id:"luma",sheet_id:second,reference:file});
assert.equal(photo.status,200);assert.equal(job.meta.character_sheet_id,second);assert.equal(job.meta.fixed_photo_id,second,"legacy photo worker must not substitute selected sheet");assert.equal(job.meta.character_name,"Luma");
assert.equal(job.meta.character_sheet_sha256,createHash("sha256").update(bytes).digest("hex"));
assert.equal((await photoTicket(deps,other,{source:"face_swap_photo",job_id:"c0688f6a-c096-4b91-963e-1c98b1306b3d",character_id:"luma",sheet_id:second,reference:file})).status,409);
const replacement=await add("Luma — Folha 01",first);assert.equal((await sheetOptions(deps,owner)).length,2);
assert.equal((await savedSheets(db,owner,"luma",first)).length,0);
assert.equal((await sheetAction(deps,other,"character-sheet-delete",{id:second})).status,404);
assert.equal((await sheetAction(deps,owner,"character-sheet-delete",{id:second})).status,200);
assert.equal((await sheetOptions(deps,owner))[0].id,replacement);
assert.equal(job.meta.character_sheet_id,second,"existing prepared job retains its reference");
assert.equal((await sheetAction(deps,owner,"character-sheet-ticket",{character_id:"luma",label:"invalid",file:{...file,size:0}})).status,400);
console.log("PASS private sheets: multiple refs, preview, selection, confirmed bytes, owner isolation, replacement, archive and unchanged job snapshot");
