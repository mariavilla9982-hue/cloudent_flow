function count(value) {
  return value != null && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
}

async function updateProfilePicture(app,target,graph,profilePath) {
  const [account] = await app.query("select config->>'profile_picture_checked_at' as checked,config->>'profile_picture_url' as url from public.platform_accounts where id=$1::uuid",[target.id]);
  if (account?.url && Date.now() - Date.parse(account.checked) < 6*3600000) return false;
  const profile = await graph(profilePath.split("?")[0] + "?fields=profile_picture_url");
  const url = new URL(profile.profile_picture_url);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !/(^|\.)(cdninstagram\.com|fbcdn\.net)$/i.test(url.hostname)) return false;
  await app.query(
    `update public.platform_accounts
      set config=coalesce(config,'{}'::jsonb)||jsonb_build_object(
        'profile_picture_url',$2::text,'profile_picture_checked_at',now()
      ),updated_at=now()
      where id=$1::uuid and external_account_id=$3 and enabled`,
    [target.id,url.href,target.externalId]
  );
  return true;
}

async function updateFollowers(app, target, profile) {
  const total = count(profile.followers_count);
  if (total === null) throw new Error("followers_count_unavailable");
  await app.query(
    `with state as (
       insert into public.instagram_follower_state(account_id,followers_count,previous_count,delta_last,last_checked_at,updated_at)
       values($1,$2,$2,0,now(),now())
       on conflict(account_id) do update set
         followers_count=excluded.followers_count, previous_count=instagram_follower_state.followers_count,
         delta_last=excluded.followers_count-instagram_follower_state.followers_count,
         last_checked_at=now(), updated_at=now(),
         last_change_at=case when excluded.followers_count<>instagram_follower_state.followers_count
                             then now() else instagram_follower_state.last_change_at end
       returning account_id
     )
     insert into public.instagram_follower_daily(account_id,day,first_count,current_count,peak_count,low_count,net_change,updated_at)
     select account_id,(now() at time zone 'America/Sao_Paulo')::date,$2,$2,$2,$2,0,now() from state
     on conflict(account_id,day) do update set
       current_count=excluded.current_count,peak_count=greatest(instagram_follower_daily.peak_count,excluded.current_count),
       low_count=least(instagram_follower_daily.low_count,excluded.current_count),
       net_change=excluded.current_count-instagram_follower_daily.first_count,updated_at=now()`,
    [target.externalId,total]
  );
  return total;
}

async function updateMediaMetrics(app, target, media, graph) {
  const insight = await graph(media.id + "/insights?metric=views,reach,saved,shares");
  const values = Object.fromEntries((insight.data || []).map(metric => [
    metric.name, count(metric.values?.[0]?.value ?? metric.total_value?.value ?? metric.value)
  ]));
  if (values.views == null) throw new Error("views_unavailable");
  await app.query(
    `with media as (
       insert into public.instagram_media (
         ig_media_id,platform_account_id,posted_at,media_type,media_product_type,caption,permalink,thumbnail_url,
         like_count,comments_count,updated_at
       ) values ($1,$2::uuid,$3::timestamptz,$4,$5,$6,$7,$8,$9,$10,now())
       on conflict(ig_media_id) do update set
         platform_account_id=excluded.platform_account_id,posted_at=excluded.posted_at,media_type=excluded.media_type,media_product_type=excluded.media_product_type,
         caption=excluded.caption,permalink=coalesce(excluded.permalink,instagram_media.permalink),
         thumbnail_url=coalesce(excluded.thumbnail_url,instagram_media.thumbnail_url),
         like_count=excluded.like_count,comments_count=excluded.comments_count,updated_at=now()
       where instagram_media.platform_account_id is null or instagram_media.platform_account_id=excluded.platform_account_id
       returning id
     )
     insert into public.metrics_snapshots (instagram_media_record_id,collected_at,views,reach,likes,comments,shares,saves,raw)
     select id,now(),$11,$12,$9,$10,$13,$14,'{"source":"neon_instagram_dashboard"}'::jsonb from media`,
    [media.id,target.id,media.timestamp,media.media_type,media.media_product_type,media.caption || null,
      media.permalink || null,media.thumbnail_url || null,count(media.like_count),count(media.comments_count),
      values.views,values.reach ?? null,values.shares ?? null,values.saved ?? null]
  );
}

export async function refreshInstagramAccountMetrics({ app, target, graph, profilePath, unified, force, limit }) {
  // Reserve the refresh atomically so browser polling and the scheduled refresh cannot overlap.
  const rows = await app.query(
    `insert into public.instagram_metrics_sync_state(account_id,last_metrics_attempt_at,last_followers_attempt_at,updated_at)
     values($1::uuid,now(),now(),now())
     on conflict(account_id) do update set last_metrics_attempt_at=now(),last_followers_attempt_at=now(),updated_at=now()
     where instagram_metrics_sync_state.last_metrics_attempt_at is null
        or instagram_metrics_sync_state.last_metrics_attempt_at < now()-interval '5 minutes'
     returning account_id`,
    [target.id]
  );
  if (!rows.length) return { account:target.username,synced:0,throttled:true };

  let followers = null;
  let followersError = null;
  let photoUpdated = false;
  try {
    const profile = await graph(profilePath);
    if (String(unified ? profile.id : profile.user_id || profile.id) !== target.externalId || String(profile.username).toLowerCase() !== target.username) {
      throw new Error("account_identity_mismatch");
    }
    const countPath = profilePath.split("?")[0] + "?fields=followers_count";
    const [countResponse,picture] = await Promise.all([
      graph(countPath),
      updateProfilePicture(app,target,graph,profilePath).catch(() => false)
    ]);
    photoUpdated = picture;
    followers = await updateFollowers(app, target, countResponse);
  } catch (error) {
    followersError = String(error.message).match(/^(meta_api_\d+|meta_token_expired|followers_count_unavailable|account_identity_mismatch)$/)?.[0] || "followers_sync_failed";
  }

  const errors = [];
  let synced = 0;
  try {
    const page = await graph(target.externalId + "/media?fields=id,timestamp,media_type,media_product_type,caption,permalink,thumbnail_url,like_count,comments_count&limit=" + limit);
    // Only the authenticated account's newest reels are refreshed here.
    const items = (page.data || []).filter(media => /^\d+$/.test(String(media.id)) && Number.isFinite(Date.parse(media.timestamp)) &&
      media.media_product_type === "REELS" && (force || Date.now() - Date.parse(media.timestamp) < 7 * 86400000));
    for (const media of items) {
      try {
        await updateMediaMetrics(app,target,media,graph);
        synced++;
      } catch (error) {
        errors.push({ id:media.id, error:/^meta_api_\d+$/.test(error.message) ? error.message : "insights_unavailable" });
      }
    }
  } catch (error) {
    errors.push({ error:/^meta_api_\d+$/.test(error.message) ? error.message : "media_sync_failed" });
  }
  await app.query(
    "update public.instagram_metrics_sync_state set followers_error=$2,metrics_error=$3,updated_at=now() where account_id=$1::uuid",
    [target.id,followersError,errors[0]?.error || null]
  );
  return { account:target.username,followers,synced,photo_updated:photoUpdated,followers_error:followersError,errors };
}
