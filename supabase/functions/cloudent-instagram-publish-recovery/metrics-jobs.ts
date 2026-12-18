export function buildInitialMetricsJob(
  scheduleId: string,
  platformAccountId: string,
  publishedAt: string,
  metricsOffsetsMinutes: unknown,
  now = Date.now()
) {
  if (!scheduleId || !platformAccountId) throw new Error("initial_metrics_job_missing_schedule_or_account");
  const publishedAtMs = Date.parse(publishedAt);
  if (!Number.isFinite(publishedAtMs)) throw new Error("initial_metrics_job_invalid_published_at");

  const configuredOffset = Array.isArray(metricsOffsetsMinutes)
    ? Number(metricsOffsetsMinutes[0])
    : Number.NaN;
  const firstOffset = Number.isFinite(configuredOffset) && configuredOffset >= 0
    ? configuredOffset
    : 30;

  return {
    job_type: "collect_metrics",
    schedule_id: scheduleId,
    platform: "instagram",
    platform_account_id: platformAccountId,
    run_at: new Date(Math.max(now, publishedAtMs + firstOffset * 60_000)).toISOString(),
    status: "pending",
    max_attempts: 10,
    payload: { metrics_stage: 0 }
  };
}

export async function ensureInitialMetricsJob(
  admin: any,
  scheduleId: string,
  platformAccountId: string,
  publishedAt: string,
  metricsOffsetsMinutes: unknown,
  now = Date.now()
) {
  const findExisting = async () => {
    const { data, error } = await admin.from("job_queue")
      .select("id,status")
      .eq("schedule_id", scheduleId)
      .eq("job_type", "collect_metrics")
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data;
  };

  const existing = await findExisting();
  if (existing) return { created: false, id: existing.id || null };

  const job = buildInitialMetricsJob(scheduleId, platformAccountId, publishedAt, metricsOffsetsMinutes, now);
  const { data, error } = await admin.from("job_queue").insert(job).select("id").single();
  if (error) {
    if (error.code === "23505") {
      const raced = await findExisting();
      if (raced) return { created: false, id: raced.id || null };
    }
    throw error;
  }
  if (!data?.id) throw new Error("initial_metrics_job_insert_missing_id");
  return { created: true, id: data.id };
}
