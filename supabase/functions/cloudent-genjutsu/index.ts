import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.49.8';
import {genjutsuApi} from '../_shared/genjutsu-api.ts';

import {geminiApiKey} from '../_shared/genjutsu-gemini.ts';

Deno.serve((req:Request)=>{
  const admin=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
  return genjutsuApi(req,{
    admin,
    supabaseUrl:Deno.env.get('SUPABASE_URL')!,apiKey:()=>geminiApiKey(admin)
  });
});
