const safeId = value => {
  const id = typeof value === "string" || typeof value === "number" ? String(value) : "";
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(id) ? id : null;
};
const safeName = value => typeof value === "string" ? value.replace(/[\u0000-\u001f]/g,"").trim().slice(0,100) : "";
const finite = value => typeof value === "number" && Number.isFinite(value);
export function graphNodeNames(payload) {
  let graph = payload;
  for (let i=0;i<6;i++) {
    if (typeof graph === "string") { try { graph=JSON.parse(graph); continue; } catch { return {}; } }
    if (!graph || typeof graph !== "object") return {};
    if (Array.isArray(graph.nodes) || Object.keys(graph).some(k => graph[k]?.class_type)) break;
    graph=graph.prompt??graph.workflow??graph.data;
  }
  const names={};
  for (const [key,node] of Array.isArray(graph?.nodes) ? graph.nodes.map(n=>[n.id,n]) : Object.entries(graph||{})) {
    const id=safeId(key), name=safeName(node?._meta?.title||node?.title||node?.class_type||node?.type);
    if (id&&name) names[id]=name;
  }
  return names;
}
export function reduceNodeTelemetry(previous,event,taskId,names={},now=Date.now()) {
  const d=event?.data, type=event?.type;
  // A task-scoped event must carry its own receipt. Never attribute other tasks to this job.
  if (!d || String(d.prompt_id||"")!==String(taskId)) return null;
  if (!["executing","progress","executed","execution_cached","execution_success","execution_error","execution_interrupted"].includes(type)) return null;
  const state=previous?.taskId===String(taskId)?structuredClone(previous):{taskId:String(taskId),current:null,history:[]};
  const at=new Date(now).toISOString();
  const name=id=>safeName(names[id])||null;
  const push=(record,status)=>{if(!record?.id)return;state.history.push({...record,endedAt:at,state:status});state.history=state.history.slice(-40);};
  const id=safeId(d.node);
  if(type==="executing"&&id){
    if(state.current?.id!==id){
      if(state.current)push(state.current,"advanced");
      state.current={id,name:name(id),startedAt:at,value:null,max:null};
    }
  }else if(type==="progress"&&id&&finite(d.value)&&finite(d.max)&&d.max>0&&d.value>=0&&d.value<=d.max){
    if(state.current?.id!==id){if(state.current)push(state.current,"advanced");state.current={id,name:name(id),startedAt:at,value:null,max:null};}
    state.current.value=d.value;state.current.max=d.max;
  }else if(type==="executed"&&id){
    if(state.current?.id===id){push(state.current,"executed");state.current=null;}
    else if(!state.history.some(n=>n.id===id&&n.state==="executed"))push({id,name:name(id),startedAt:null},"executed");
  }else if(type==="execution_cached"&&Array.isArray(d.nodes)){
    for(const raw of d.nodes.slice(0,40)){const cached=safeId(raw);if(cached&&!state.history.some(n=>n.id===cached&&n.state==="cached"))push({id:cached,name:name(cached),startedAt:null},"cached");}
  }else if(type==="execution_success"||type==="execution_error"||type==="execution_interrupted"||(type==="executing"&&d.node===null)){
    if(state.current){push(state.current,type==="execution_error"?"failed":type==="execution_interrupted"?"interrupted":"advanced");state.current=null;}
  }else return null;
  if(state.current&&!state.current.name)state.current.name=name(state.current.id);
  state.observedAt=at;
  return state;
}
