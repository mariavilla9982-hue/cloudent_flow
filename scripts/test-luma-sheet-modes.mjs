import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {webcrypto} from "node:crypto";
const status={textContent:""},error={textContent:""},controls=[{},{}];
const form={querySelector:s=>s==="[data-pipeline-status]"?status:s==="[data-pipeline-error]"?error:{},querySelectorAll:()=>controls};
const root={querySelector:s=>s==="form"?form:null,querySelectorAll:()=>[]};
let frameCount=0;
const tickets=[],uploads=[],confirmed=[];
const ui={NEON_BACKEND:false,document:{createElement:tag=>tag==="video"?{duration:12.5,removeAttribute(){},load(){},set src(v){queueMicrotask(()=>this.onloadedmetadata?.());}}:{textContent:""},head:{appendChild(){}},querySelector:()=>null,getElementById:()=>null},cloudSession:{user:{id:"owner"}},currentPage:"other",window:{},setInterval(){},setTimeout,clearTimeout,queueMicrotask,File,URL:{createObjectURL:f=>"blob:"+f.name,revokeObjectURL(){}},crypto:webcrypto,extractFirstFrameBlob:async()=>{frameCount++;return new Blob(["frame"]);},uploadFaceSwapPart:async(part,file)=>uploads.push(file.name),cloudFetch:async(path,options)=>{if(!options)return {jobs:[]};const b=JSON.parse(options.body);if(path.includes("ticket")){tickets.push(b);return {job_id:b.job_id,original:{},reference:b.sheet_id==="manual-sheet"?null:{}};}confirmed.push(b.job_id);return {ok:true}}};
vm.createContext(ui);
vm.runInContext(fs.readFileSync("image-pipeline-ui.js","utf8").replace("  if(sources[currentPage])render(currentPage);","  window.test={addBatchFiles,submitBatch,drafts,batchMode,characters,photoCharacters,syncPhotoCharacters,faceSwapSheets,syncManualLuma,setSheets:value=>{sheets=value;}};"),ui);
const t=ui.window.test;
assert(t.photoCharacters.some(c=>c.id==="sahry_japah"),"before backend config loads");
ui.NEON_BACKEND=true;
t.syncPhotoCharacters();
assert(t.photoCharacters.some(c=>c.id==="luma"));
t.addBatchFiles([new File(["v1"],"a.mp4",{type:"video/mp4"}),new File(["v2"],"b.mp4",{type:"video/mp4"}),new File(["v3"],"manual.mp4",{type:"video/mp4"})]);
const [automatic,ready,manual]=t.drafts.faceSwap.entries;
automatic.characters=["luma"];automatic.sheets={luma:"sheet-2"};
const manualRef={id:"manual-sheet",character_id:"luma",label:"Luma — Folha manual",preview_url:"https://storage.test/manual"};
const autoRef={id:"sheet-2",character_id:"luma",label:"Luma — Folha automática (Face Swap)",preview_url:"https://storage.test/auto"};
t.setSheets([manualRef,autoRef]);
assert.deepEqual(Array.from(t.faceSwapSheets("luma"),x=>x.id),["sheet-2"]);
assert(!t.photoCharacters.some(c=>c.id==="sahry_japah"));
assert(t.characters.some(c=>c.id==="sahry_japah"));
manual.mode="luma_manual";
t.syncManualLuma({querySelector:()=>null},manual);
assert.equal(manual.manualSheet,"manual-sheet");
assert(t.batchMode(manual).includes("Luma — Folha manual · sem Face Swap"));
ready.mode="ready";ready.readyPhoto=new File(["photo"],"ready.jpg",{type:"image/jpeg"});
assert(t.batchMode(automatic).includes("Face Swap automático"));
assert(t.batchMode(ready).includes("Foto pronta"));
await t.submitBatch(root);
assert.equal(tickets.length,3);assert.equal(tickets[0].sheet_id,"sheet-2");
assert.equal(tickets[0].input_mode,undefined);
assert.equal(tickets[1].input_mode,"manual_frame");assert.equal(tickets[1].reference.name,"ready.jpg");
assert.equal(tickets[1].workflow_key,"genjutsu");
assert.equal(tickets[2].input_mode,"manual_frame");assert.equal(tickets[2].character_id,"luma");assert.equal(tickets[2].sheet_id,"manual-sheet");assert.equal(tickets[2].reference,undefined);
assert.equal(frameCount,1,"only automatic mode extracts frame");
assert.deepEqual(uploads,["a.mp4","primeiro-frame.jpg","b.mp4","ready.jpg","manual.mp4"]);
assert.equal(confirmed.length,3);assert.equal(t.drafts.faceSwap.entries.length,0);
console.log("PASS Luma UI: manual direct, automatic exact sheet, photo choice hides Sahry, original ready-photo mode unchanged");

import {createHash} from "node:crypto";
import {genjutsuTicket} from "../lib/neon-genjutsu.js";
import {photoTicket} from "../lib/neon-face-swap-photo.js";
const owner="50214ea0-b11e-4720-a083-28716bc903a0",other="50214ea0-b11e-4720-a083-28716bc903a1",sheetId="c0688f6a-c096-4b91-963e-1c98b1306b3d",jobId="6e2337ea-2201-43b6-bcde-b11805e22f2a";
const b=Buffer.from([255,216,255,224,0,0,255,217]),sha=createHash("sha256").update(b).digest("hex");
const sheet={id:sheetId,character_key:"luma",label:"Luma — Folha manual",mime_type:"image/jpeg",size_bytes:b.length,sha256:sha,storage_path:owner+"/character-sheets/"+sheetId+"/"+sha+".jpg"};
let job=null,stored=null,puts=0;
const db={query:async(q,args)=>{
 if(q.startsWith("select id,character_key"))return args[0]===owner&&args[2]===sheetId?[sheet]:[];
 if(q.startsWith("select * from public.face_swap_jobs"))return job&&args[1]===owner?[job]:[];
 if(q.includes("insert into public.face_swap_jobs")){job={id:jobId,original_storage_path:args[2],original_size_bytes:args[5],original_mime_type:args[4],frame_storage_path:args[6],frame_size_bytes:args[9],frame_mime_type:args[8],meta:JSON.parse(args[10])};return [];}
 throw new Error(q);
}};
const dep={db,storage:async()=>({}),sign:(_,method,path)=>"https://storage.test/"+path,
verify:async(_,path,size)=>{if(!stored||stored.length!==size)throw Error("not saved");},
key:async()=>"test",gemini:async()=>"test",
fetcher:async(url,opts)=>{
 if(url.includes("getJsonApiFormat"))return Response.json({code:0,data:{"970":{class_type:"VHS_LoadVideo",inputs:{video:""}},"496":{class_type:"LoadImage",inputs:{image:""}},"910":{class_type:"PrimitiveStringMultiline",inputs:{value:""}},"482":{class_type:"VHS_VideoCombine",inputs:{}}}});
 if(url.includes("generativelanguage"))return Response.json({supportedGenerationMethods:["generateContent"]});
 if(url.endsWith(sheet.storage_path))return new Response(b,{headers:{"Content-Type":"image/jpeg"}});
 if(opts.method==="PUT"){puts++;stored=Buffer.from(opts.body);return new Response(null,{status:200});}
 throw new Error(url);
}};
const body={job_id:jobId,input_mode:"manual_frame",duration_seconds:10,character_id:"luma",sheet_id:sheetId,original:{name:"video.mp4",type:"video/mp4",size:100}};
assert.equal((await genjutsuTicket(dep,other,body)).status,409);
assert.equal((await photoTicket(dep,owner,{...body,source:"face_swap_photo"})).status,400);
const ticket=await genjutsuTicket(dep,owner,body);
assert.equal(ticket.status,200);assert.equal(ticket.body.reference,null);assert.deepEqual(stored,b);assert.equal(job.meta.character_name,"Luma");assert.equal(job.meta.character_sheet_id,sheetId);assert.equal(job.meta.character_sheet_sha256,sha);
assert.equal((await genjutsuTicket(dep,owner,body)).status,200);assert.equal(puts,1);
sheet.label="Luma — Folha automática (Face Swap)";
assert.equal((await genjutsuTicket(dep,owner,body)).status,409);
console.log("PASS Luma backend: private owner-bound byte snapshot, direct no Face Swap, immutable retries, no auto/manual interchange.");
