export async function loadNeonActivity(db, workspace) {
  const [[setting], publications, accounts] = await Promise.all([
    db`
      select value->'enabled' = 'true'::jsonb as enabled, value->>'starts_at' as starts_at
      from public.app_settings where key = 'neon_instagram_agenda'
    `,
    db`
      select s.published_at as time, a.account_label as account
        from public.schedules s
        join public.platform_accounts a on a.id = s.platform_account_id
       where a.workspace_id = ${workspace}::uuid and a.platform = 'instagram'
         and s.platform = 'instagram' and s.status = 'published'
         and s.instagram_media_id is not null and s.published_at is not null
       order by s.published_at desc limit 12
    `,
    db`
      select a.account_label as account, fs.last_checked_at as time, ms.metrics_error is not null as media_error,
             ms.followers_error is not null as followers_error
        from public.platform_accounts a
        left join public.instagram_metrics_sync_state ms on ms.account_id = a.id
        left join public.instagram_follower_state fs on fs.account_id = a.external_account_id
       where a.workspace_id = ${workspace}::uuid and a.platform = 'instagram' and a.enabled and a.config->>'token_storage'='neon_encrypted_vault'
       order by a.account_label
    `
  ]);
  const checked = accounts.filter(account => account.time);
  const events = [
    ...publications.map(row => ({ time: row.time, type: "publish", title: "Reel publicado", detail: row.account })),
    ...checked.map(row => ({ time: row.time, type: "metric", title: "Seguidores coletados", detail: row.account }))
  ].sort((a, b) => Date.parse(b.time) - Date.parse(a.time)).slice(0, 16);
  return {
    publication: {
      enabled: setting?.enabled === true && Number.isFinite(Date.parse(setting.starts_at)),
      last_published_at: publications[0]?.time ?? null
    },
    metrics: {
      checked_accounts: checked.length,
      connected_accounts: accounts.length,
      oldest_checked_at: checked.map(row => row.time).sort()[0] ?? null,
      has_errors: accounts.some(row => row.media_error || row.followers_error)
    },
    events
  };
}
