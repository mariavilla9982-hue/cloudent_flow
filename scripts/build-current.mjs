import {build} from "esbuild";
const path="supabase/functions/cloudent-current";
await build({entryPoints:[path+"/entry.js"],bundle:true,platform:"node",format:"esm",outfile:"/tmp/current.ts",external:["npm:*"],alias:{"@neondatabase/serverless":"./"+path+"/database.js"},plugins:[{name:"session",setup(b){b.onResolve({filter:/neon-auth\.js$/},()=>({path:process.cwd()+"/"+path+"/session.js"}))}}],define:{"process.env":"globalThis.cfEnv"},banner:{js:'import {Buffer as NodeBuffer} from "node:buffer"; globalThis.Buffer ??= NodeBuffer; globalThis.cfEnv ??= {};'}});
