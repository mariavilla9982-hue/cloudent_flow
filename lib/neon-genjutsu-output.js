import { reduceNodeTelemetry } from "./neon-genjutsu-telemetry.js";

const origin = "https://www.runninghub.ai";
const defaultNodeId = "482";
const routeKeys = ["Rh-Comfy-Auth","Rh-Identify","c_host","c_port","clientId","workflowId","target"];

function socketAddress(raw) {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    if (url.protocol === "wss:" && url.host === new URL(origin).host &&
        !url.username && !url.password && url.searchParams.get("Rh-Comfy-Auth")) return url;
  } catch {}
  return null;
}

function outputFile(event, taskId, nodeId) {
  const data = event?.data;
  if (event?.type !== "executed" || String(data?.prompt_id) !== taskId || String(data?.node) !== nodeId) return null;
  for (const kind of ["videos","gifs","images"]) {
    const files = data.output?.[kind];
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      const filename = String(file?.filename || "");
      const subfolder = String(file?.subfolder || "");
      if (filename.length <= 255 && subfolder.length <= 1024 && /^[^/\\\u0000-\u001f]+\.mp4$/i.test(filename) &&
          !filename.includes("..") && !subfolder.split(/[\\/]/).includes("..") &&
          !/[\u0000-\u001f]/.test(subfolder) && (file?.type || "output") === "output") {
        return { filename,subfolder,taskId,nodeId };
      }
    }
  }
  return null;
}

export function genjutsuViewAddress(channel, file, taskId, nodeId = defaultNodeId) {
  const socket = socketAddress(channel);
  const validated = outputFile({ type:"executed",data:{ prompt_id:file?.taskId,node:file?.nodeId,output:{ videos:[file] } } },taskId,nodeId);
  if (!socket || !validated) return null;
  const view = new URL("/view",origin);
  for (const key of routeKeys) {
    const value = socket.searchParams.get(key);
    if (value) view.searchParams.set(key,value);
  }
  view.searchParams.set("filename",validated.filename);
  view.searchParams.set("subfolder",validated.subfolder);
  view.searchParams.set("type","output");
  return view.href;
}

export async function watchGenjutsuOutput(channel, taskId, {
  Socket = globalThis.WebSocket, timeout = 20000, onFailure, nodeId = defaultNodeId, telemetry, nodeNames = {}, onTelemetry
} = {}) {
  const address = socketAddress(channel);
  if (!address || !Socket) return null;
  let socket;
  try { socket = new Socket(address.href); } catch { return null; }
  return new Promise(resolve => {
    let closed = false;
    let observed = telemetry;
    const settle = file => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve(file);
    };
    const timer = setTimeout(() => settle(null),timeout);
    socket.addEventListener("error",() => settle(null),{ once:true });
    socket.addEventListener("close",() => settle(null),{ once:true });
    socket.addEventListener("message",message => {
      if (typeof message.data !== "string") return;
      let event;
      try { event = JSON.parse(message.data); } catch { return; }
      if(onTelemetry){
        const next = reduceNodeTelemetry(observed,event,taskId,nodeNames);
        if(next){observed=next;try{onTelemetry(next);}catch{}}
      }
      const file = outputFile(event,taskId,nodeId);
      if (file) settle(file);
      if (event?.type === "execution_error" && String(event?.data?.prompt_id) === taskId && onFailure) {
        onFailure(event.data);
      }
    });
  });
}

