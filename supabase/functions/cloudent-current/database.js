import postgres from "npm:postgres@3.4.7";
export const sql=postgres(Deno.env.get('SUPABASE_DB_URL'),{prepare:false,max:3,idle_timeout:5,connect_timeout:10,transform:{undefined:null}});
const bind=v=>Array.isArray(v)?sql.array(v):v;
function query(text,values=[]){return sql.unsafe(text,values.map(bind));}
const db=(parts,...values)=>query(parts.reduce((a,b,i)=>a+'$'+i+b),values);
db.query=query;
export function neon(){return db}
