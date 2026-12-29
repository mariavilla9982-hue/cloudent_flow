import { validPanelScope } from "../supabase/functions/cloudent-api/panel-view.ts";
import { accountAmounts, taskAmounts } from "../supabase/functions/_shared/runninghub-points.ts";
import { statementFilter } from "../supabase/functions/_shared/points-statement.ts";
import { sameAppOrigin } from "./app-origins.js";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function panelView(req,res,{db,userId,json,body}) {
  const prefix = "panel_view_" + userId + "_";
  if (req.method === "GET") {
    const rows = await db`select key,value from public.app_settings where left(key,${prefix.length}::int)=${prefix} limit 50`;
    return json(res,200,{ views:Object.fromEntries(rows.map(row => [row.key.slice(prefix.length),row.value])
      .filter(([scope]) => validPanelScope(scope))) });
  }
  if (req.method !== "PATCH") return json(res,405,{ error:"method_not_allowed" });
  if (!sameAppOrigin(req)) return json(res,403,{ error:"origin_not_allowed" });
  const scope = body.scope;
  if (!validPanelScope(scope) || !["clear","restore"].includes(body.operation)) {
    return json(res,400,{ error:"invalid_panel_scope" });
  }
  const ids = body.operation === "clear" ? body.ids : [];
  if (!Array.isArray(ids) || ids.length > 1000 || ids.some(id => typeof id !== "string" || !uuid.test(id))) {
    return json(res,400,{ error:"invalid_panel_items" });
  }
  const value = { before:body.operation === "clear" ? new Date().toISOString() : null, ids:[...new Set(ids)] };
  await db`insert into public.app_settings(key,value,updated_at)
    values(${prefix + scope},${JSON.stringify(value)}::jsonb,now())
    on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at`;
  return json(res,200,{ ok:true,scope,value });
}

export async function scaleMetrics(req,res,{db,url,json,workspace,action}) {
  if (action === "upcoming" && req.method === "GET") {
    const account = url.searchParams.get("account_id") || "";
    if (!uuid.test(account)) return json(res,400,{ error:"invalid_account_id" });
    const [owned] = await db`select id from public.platform_accounts
      where id=${account}::uuid and workspace_id=${workspace}::uuid and platform='instagram'`;
    if (!owned) return json(res,404,{ error:"account_not_found" });
    const rows = await db`
      select s.id,s.scheduled_at,s.status,s.last_error,s.instagram_scale_caption,
             jsonb_build_object('file_name',v.file_name,'caption',v.caption) as videos
      from public.schedules s left join public.videos v on v.id=s.video_id
      where s.platform_account_id=${account}::uuid and s.platform='instagram' and
            s.status in ('scheduled','queued','processing','failed')
      order by case when s.status='failed' then 1 else 0 end,
        case when s.status<>'failed' then s.scheduled_at end,
        case when s.status='failed' then s.scheduled_at end desc
      limit 40`;
    return json(res,200,{ upcoming:rows.filter(row=>row.status!=="failed").slice(0,30),
      failed:rows.filter(row=>row.status==="failed").slice(0,10) });
  }
  if (req.method !== "GET" || (action && action !== "summary")) {
    return json(res,405,{ error:"instagram_scale_action_unavailable" });
  }
  const from = new Date(url.searchParams.get("from") || "");
  const until = new Date(url.searchParams.get("until") || "");
  const span = until - from;
  if (!Number.isFinite(span) || span <= 0 || span > 61*86400000) {
    return json(res,400,{ error:"invalid_metrics_period" });
  }
  const start = from.toISOString(), end = until.toISOString();
  const accounts = await db`
    select a.id,a.account_label,a.enabled, a.config->'calendar_policy' as calendar_policy,
           case when not a.enabled then 'disconnected'
                when a.config->>'status'='reconnect_required' then 'reconnect_required'
                else 'connected' end as connection_status,
           l.mother_id, l.position as child_position, l.sync_enabled,
           coalesce(q.scheduled,0) as scheduled, coalesce(q.published,0) as published,
           coalesce(q.failed,0) as failed, m.views
    from public.platform_accounts a
    left join public.instagram_scale_links l on l.child_id=a.id
    left join lateral (
      select count(*) filter(where s.status in ('scheduled','queued','processing')) as scheduled,
             count(*) filter(where s.status='published' and s.published_at>=${start}::timestamptz and s.published_at<${end}::timestamptz) as published,
             count(*) filter(where s.status='failed' and s.scheduled_at>=${start}::timestamptz and s.scheduled_at<${end}::timestamptz) as failed
      from public.schedules s where s.platform='instagram' and s.platform_account_id=a.id
    ) q on true
    left join lateral (
      select sum(i.views) as views from public.latest_instagram_metrics i
      where i.platform_account_id=a.id and i.media_product_type='REELS'
        and i.posted_at>=${start}::timestamptz and i.posted_at<${end}::timestamptz
    ) m on true
    where a.workspace_id=${workspace}::uuid and a.platform='instagram' and a.enabled
    order by a.created_at,a.id`;
  return json(res,200,{ accounts });
}

export async function syncPoints(db,key,request,checkBalance) {
  const [lease] = await db`select public.claim_runninghub_balance() as claimed`;
  if (!lease?.claimed) return;
  try {
    const data = await checkBalance(key);
    const balance = accountAmounts(data);
    if (balance.points === null && balance.coins === null && balance.money === null) throw new Error("balance_unavailable");
    await db`update public.runninghub_balance set points=${balance.points},coins=${balance.coins},
      money=${balance.money},currency=${balance.currency},fetched_at=now(),error=null where id=true`;
  } catch {
    await db`update public.runninghub_balance set error='Saldo indisponível. Última leitura preservada.' where id=true`;
  }
  const rows = await db`select * from public.claim_runninghub_charges()`;
  await Promise.allSettled(rows.map(async row => {
    const response = await request(key,"/openapi/v2/query",{ taskId:row.task_id });
    const charge = taskAmounts(response,row.task_id);
    if (!charge) return;
    const next = charge.settled || row.attempts >= 12 ? "1 day" : "5 minutes";
    await db`update public.runninghub_charges set provider_status=${charge.provider_status},points=${charge.points},
      coins=${charge.coins},money=${charge.money},third_party_money=${charge.third_party_money},settled=${charge.settled},
      checked_at=now(),next_check_at=now()+${next}::interval where task_id=${row.task_id} and attempts=${row.attempts}`;
  }));
}

export async function runningHubPoints(req,res,{db,url,json,action,getKey,request,checkBalance}) {
  if (req.method === "GET" && action === "statement") {
    let filter;
    try { filter = statementFilter(url); } catch { return json(res,400,{ error:"invalid_filter" }); }
    const args = [filter.since,filter.until,filter.module];
    const where = "where ($1::timestamptz is null or started_at >= $1::timestamptz and started_at < $2::timestamptz) and ($3='all' or module=$3)";
    const [rows,[count]] = await Promise.all([
      db.query("select task_id,job_id,module,started_at,points::float8,provider_status,settled,checked_at from public.runninghub_charges "
        + where + " order by started_at desc,task_id desc limit 50 offset $4",[...args,filter.page*filter.size]),
      db.query("select count(*)::int as total from public.runninghub_charges " + where,args)
    ]);
    return json(res,200,{ rows,count:count.total,...filter,timezone:"America/Sao_Paulo" });
  }
  if (req.method !== "GET" && !(req.method === "POST" && action === "refresh")) {
    return json(res,405,{ error:"method_not_allowed" });
  }
  if (req.method === "POST" && !sameAppOrigin(req)) return json(res,403,{ error:"origin_not_allowed" });
  const key = await getKey();
  if (key) await syncPoints(db,key,request,checkBalance);
  const [row] = await db`select public.runninghub_points_summary() as summary`;
  return json(res,200,{ ...row.summary,backend:"neon",configured:!!key });
}
