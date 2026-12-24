import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const source=fs.readFileSync(new URL("../index.html",import.meta.url),"utf8");
const start=source.indexOf("// Face Swap only:"),end=source.indexOf("async function extractFirstFrameBlob",start);
assert(start>=0&&end>start);
const pixels=(fn)=>Uint8ClampedArray.from({length:64*64*4},(_,i)=>i%4===3?255:fn(Math.floor(i/4),i%4));
const blank=pixels(()=>0),white=pixels(()=>255),flat=pixels(()=>88),dark=pixels(i=>i%2?7:35),normal=pixels((i,c)=>i%7===0?210:45+c*35);
let frameList=[],reads=[],released=0,drawn=0;
class Video extends EventTarget{
  constructor(){super();this.duration=2;this.readyState=0;this.videoWidth=320;this.videoHeight=240;this.seeking=false;this.time=0;}
  get currentTime(){return this.time;}
  set currentTime(t){this.time=t;this.seeking=true;this.readyState=1;queueMicrotask(()=>{this.seeking=false;this.readyState=2;this.dispatchEvent(new Event("seeked"));});}
  load(){if(!this.src)return;queueMicrotask(()=>{this.readyState=2;this.dispatchEvent(new Event("loadeddata"));});}
  removeAttribute(){this.src="";}
  remove(){released++;}
}
class Canvas{
  getContext(){return {drawImage:source=>{this.data=source instanceof Video?frameList.find(f=>source.currentTime<f.until)?.data||frameList.at(-1).data:source.data;if(source instanceof Video)reads.push(source.currentTime);drawn++;},
    getImageData:()=>({data:this.data})};}
  toBlob(cb){cb({size:1234,width:this.width,height:this.height,data:this.data});}
}
const ctx={document:{createElement:tag=>tag==="video"?new Video():new Canvas()},Date,Math,Set,Promise,setTimeout,clearTimeout,setInterval,clearInterval,Event,Uint8ClampedArray};
vm.createContext(ctx);vm.runInContext(source.slice(start,end),ctx);
assert.equal(ctx.faceSwapFrameHasContent(blank),false);assert.equal(ctx.faceSwapFrameHasContent(white),false);assert.equal(ctx.faceSwapFrameHasContent(flat),false);assert.equal(ctx.faceSwapFrameHasContent(dark),true);assert.equal(ctx.faceSwapFrameHasContent(normal),true);
for(const [label,initial] of [["black",blank],["white",white],["flat",flat]]){
  reads=[];frameList=[{until:0.8,data:initial},{until:2.1,data:normal}];
  const output=await ctx.extractFaceSwapFrameBlob("blob:test");
  assert.equal(output.width,320);assert.equal(output.height,240);assert.equal(output.data,normal);assert(reads.includes(1));assert(reads.includes(0));
  console.log("PASS",label,"intro skipped");
}
reads=[];frameList=[{until:2.1,data:dark}];assert.equal((await ctx.extractFaceSwapFrameBlob("blob:test")).data,dark);assert(reads.every(t=>t===0));
frameList=[{until:2.1,data:blank}];await assert.rejects(ctx.extractFaceSwapFrameBlob("blob:test"),/Nenhum frame válido/);assert.equal(released,5);
assert(source.includes("if(skipBlank&&offset===null)return extractFaceSwapFrameBlob"));
for(const file of ["image-pipeline-ui.js","genjutsu-ui.js"])assert.match(fs.readFileSync(new URL("../"+file,import.meta.url),"utf8"),/extractFirstFrameBlob\([^\n]+\{skipBlank:true\}/);
assert.match(source,/extractFirstFrameBlob\(objectUrl,\{skipBlank:true\}\)/);
assert.match(source,/extractFirstFrameBlob\(row.videoBlobUrl\)/);
console.log("PASS dark detail retained, blank-only rejected, cleanup, callsites scoped");
