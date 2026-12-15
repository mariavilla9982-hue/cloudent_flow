import { randomUUID } from "node:crypto";

const eligibleTrial = `
  t.is_trial and t.trial_kind='prepost' and t.hidden_at is null
  and t.storage_deleted_at is null and t.storage_provider='r2'
  and t.media_clean_status in ('ready','skipped')
  and t.instagram_media_id is null and t.published_at is null
  and s.platform='instagram' and s.status in ('scheduled','queued','processing')
  and s.instagram_media_id is null and s.scheduled_at > now()
  and a.platform='instagram' and a.enabled
  and (t.meta->>'platform_account_id' is null or t.meta->>'platform_account_id'=a.id::text)
  and public.instagram_trial_block_reason(a.id::text,t.scheduled_at) is null
`;

export async function processNeonInstagramTrials({ app, workspace, targets, graph, getToken, getVideoUrl, graphBase }) {
  const worker = "neon-trial-" + randomUUID();
  const jobs = await app.query(`
    with candidates as (
      select t.id, a.id as account_id, a.config as account_config, a.external_account_id
      from public.reel_test_publications t
      join public.schedules s on s.id=t.linked_schedule_id
      join public.platform_accounts a on a.id=s.platform_account_id
      where ${eligibleTrial} and a.workspace_id=$1::uuid and a.id=any($2::uuid[])
        and t.status in ('scheduled','processing','container_created','ready')
        and t.meta->>'publish_started_at' is null
        and t.scheduled_at <= now()+interval '45 minutes'
        and case when t.container_id is null and t.attempt_count=0
            then coalesce(t.next_attempt_at,t.scheduled_at) <= now()+interval '45 minutes'
            else coalesce(t.next_attempt_at,t.scheduled_at) <= now() end
        and (t.container_id is not null or t.attempt_count<t.max_attempts)
        and (t.locked_at is null or t.locked_at<now()-interval '10 minutes')
      order by (t.scheduled_at>now()), t.scheduled_at
      for update of t skip locked limit 2
    )
    update public.reel_test_publications t
    set status='processing', locked_at=now(), locked_by=$3, updated_at=now(),
        attempt_count=t.attempt_count+case when t.container_id is null then 1 else 0 end,
        meta=coalesce(t.meta,'{}'::jsonb)||jsonb_build_object('platform_account_id',c.account_id)
    from candidates c where t.id=c.id
    returning t.id,t.container_id,t.scheduled_at,t.attempt_count,t.max_attempts,
      t.storage_path,t.caption,t.cover_offset_ms,t.graduation_strategy,t.meta,
      c.account_id,c.account_config,c.external_account_id,
      public.instagram_calendar_captions_paused(c.account_id) as captions_paused
  `, [workspace, targets.map(target => target.id), worker]);

  const results = await Promise.all(jobs.map(async job => {
    const args = [job.id, worker];
    const result = (state, details = {}) => ({ id: job.id, state, ...details });
    let container = job.container_id;
    let sending = false;
    const release = async (status, error = null, minutes = 0) => {
      await app.query(`
        update public.reel_test_publications
        set status=$3, container_id=$4, last_error=$5,
            next_attempt_at=case
              when $3='ready' then greatest(scheduled_at,now()+interval '1 minute')
              when $6::int>0 then now()+make_interval(mins=>$6::int) end,
            locked_at=null, locked_by=null, updated_at=now()
        where id=$1::uuid and locked_by=$2
      `, [...args, status, container, error, minutes]);
    };

    try {
      const target = targets.find(account => account.id === job.account_id);
      if (!target || job.external_account_id !== target.externalId ||
          String(job.account_config?.username || "").toLowerCase() !== target.username) {
        await release("failed", "instagram_account_mapping_mismatch");
        return result("failed", { error: "instagram_account_mapping_mismatch" });
      }
      const token = await getToken(target.credential);
      const base = graphBase(job.account_config);
      if (!container) {
        const created = await graph(base, target.externalId + "/media", token, "POST", {
          media_type: "REELS",
          video_url: await getVideoUrl(job.storage_path),
          caption: job.captions_paused ? "" : String(job.caption || "").slice(0, 2200),
          share_to_feed: "false",
          thumb_offset: String(Math.max(0, Math.min(60000, Number(job.cover_offset_ms ?? 3500)))),
          trial_params: JSON.stringify({
            graduation_strategy: String(job.graduation_strategy).toUpperCase() === "SS_PERFORMANCE"
              ? "SS_PERFORMANCE" : "MANUAL"
          })
        });
        container = String(created.id || "");
        if (!container) throw new Error("trial_container_receipt_missing");
        const saved = await app.query(`
          update public.reel_test_publications
          set status='container_created',container_id=$3,updated_at=now(),
              meta=meta||jsonb_build_object('neon_trial_container',true,'caption_suppressed',$4::boolean)
          where id=$1::uuid and locked_by=$2 returning id
        `, [...args, container, job.captions_paused]);
        if (!saved.length) return result("lease_lost");
      } else if (job.meta?.neon_trial_container !== true) {
        await release("failed", "trial_container_origin_unverified");
        return result("failed", { error: "trial_container_origin_unverified" });
      } else if (job.captions_paused && job.meta?.caption_suppressed !== true) {
        container = null;
        await release("scheduled", null, 1);
        return result("caption_policy_changed");
      }

      const state = await graph(base, container + "?fields=status_code,status", token);
      if (["ERROR", "EXPIRED"].includes(state.status_code)) {
        container = null;
        const retry = Number(job.attempt_count) < Number(job.max_attempts);
        const error = "trial_container_" + state.status_code.toLowerCase();
        await release(retry ? "scheduled" : "failed", error, retry ? 2 : 0);
        return result(retry ? "retry_scheduled" : "failed", { error });
      }
      if (state.status_code === "PUBLISHED") {
        await release("publishing", "trial_publish_confirmation_required");
        return result("confirmation_required");
      }
      if (state.status_code !== "FINISHED") {
        await release("container_created", null, 1);
        return result("container_processing");
      }

      const [permission] = await app.query(`
        update public.reel_test_publications t
        set status='publishing', meta=meta||jsonb_build_object('publish_started_at',now()),
            updated_at=now()
        from public.schedules s join public.platform_accounts a on a.id=s.platform_account_id
        where t.id=$1::uuid and t.locked_by=$2 and t.container_id=$3
          and t.linked_schedule_id=s.id and a.id=$4::uuid and a.external_account_id=$5
          and a.workspace_id=$6::uuid and ${eligibleTrial}
          and t.scheduled_at<=now() and t.meta->>'publish_started_at' is null
          and (not public.instagram_calendar_captions_paused(a.id) or t.meta->>'caption_suppressed'='true')
        returning t.id
      `, [...args, container, target.id, target.externalId, workspace]);
      if (!permission) {
        await release("ready");
        return result("container_ready");
      }
      sending = true;
      const published = await graph(base, target.externalId + "/media_publish", token, "POST", { creation_id: container });
      const mediaId = String(published.id || "");
      if (!mediaId) throw new Error("trial_publish_receipt_missing");
      const confirmed = await app.query(`
        update public.reel_test_publications
        set status='published',instagram_media_id=$3,published_at=now(),published_as_trial=true,
            metrics_stage=0,next_metric_at=now()+interval '30 minutes',
            next_attempt_at=null,last_error=null,locked_at=null,locked_by=null,updated_at=now()
        where id=$1::uuid and locked_by=$2 returning id
      `, [...args, mediaId]);
      return confirmed.length ? result("published", { instagram_media_id: mediaId }) : result("confirmation_required");
    } catch (error) {
      const providerError = String(error?.metaMessage || "");
      const code = Number(error?.code);
      const refused = /follower|seguidor|not eligible|inelegível/i.test(providerError);
      const reason = refused ? "trial_not_eligible"
        : code === 190 ? "instagram_reconnect_required"
        : code ? "meta_api_" + code : "trial_processing_failed";
      if (sending) {
        await release("publishing", "trial_publish_confirmation_required");
        return result("confirmation_required", { error: reason });
      }
      const retry = !refused && ![100,190,200].includes(code) &&
        (container || Number(job.attempt_count) < Number(job.max_attempts));
      await release(retry ? (container ? "container_created" : "scheduled") : "failed", reason, retry ? 2 : 0);
      return result(retry ? "retry_scheduled" : "failed", { error: reason });
    }
  }));
  return { claimed: jobs.length, processed: results };
}
