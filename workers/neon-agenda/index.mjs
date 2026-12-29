import { refreshNeonInstagramDashboard, runNeonGenjutsu, tickNeonInstagramAgenda, tickNeonInstagramTrials, tickNeonRunningHubPoints, tickNeonFaceSwapPhotos } from "../../lib/neon-instagram-worker.js";

const TRIGGERS = { "/tick":"cloudentflow-agenda", "/trials":"cloudentflow-trials", "/metrics":"cloudentflow-metrics", "/genjutsu":"cloudentflow-genjutsu", "/photo":"cloudentflow-face-photo" };

export default {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method !== "POST" || !Object.hasOwn(TRIGGERS,path)) return new Response(null, { status: 404 });
    // The Neon Functions proxy strips all client-supplied x-neon-* headers.
    const invocationId = request.headers.get("x-neon-trigger-invocation-id");
    if (!invocationId) return new Response(null, { status: 401 });
    const event = await request.json().catch(() => null);
    if (event?.version !== 1 || event.invocation_id !== invocationId ||
        event.trigger?.type !== "schedule" || event.trigger.name !== TRIGGERS[path] ||
        !Number.isFinite(Date.parse(event.data?.scheduled_at))) {
      return new Response(null, { status: 401 });
    }

    if (path === "/photo") {
      const state = await tickNeonFaceSwapPhotos();
      console.log("cloudentflow-face-photo",JSON.stringify(state));
      return Response.json(state,{ headers:{ "Cache-Control":"no-store" } });
    }
    if (path === "/genjutsu") {
      const state = await runNeonGenjutsu(process.env.CF_NEON_GENJUTSU_DIAGNOSE === "true");
      console.log("cloudentflow-genjutsu", JSON.stringify(state));
      return Response.json(state, { status:state.state === "database_unavailable" ? 503 : 200, headers:{ "Cache-Control":"no-store" } });
    }
    if (path === "/metrics") {
      const [accounts,points] = await Promise.all([
        refreshNeonInstagramDashboard(),
        tickNeonRunningHubPoints().catch(() => ({ available:false }))
      ]);
      const ok = accounts.some(account => account.synced || account.followers != null || account.throttled);
      console.log("cloudentflow-metrics", JSON.stringify({ ok, accounts, points }));
      return Response.json({ ok, accounts }, { status:ok ? 200 : 502, headers:{ "Cache-Control":"no-store" } });
    }
    if (path === "/trials") {
      try {
        const state = await tickNeonInstagramTrials();
        console.log("cloudentflow-trials", JSON.stringify(state));
        return Response.json(state, { headers:{ "Cache-Control":"no-store" } });
      } catch (error) {
        console.error("cloudentflow-trials", error?.code || error?.name || "unknown");
        return Response.json({ ok:false, error:"trial_worker_unavailable" }, { status:503 });
      }
    }
    const mode = process.env.CF_NEON_AGENDA_DIAGNOSE === "true" ? "diagnose" : "run";
    const result = await tickNeonInstagramAgenda(mode);
    console.log("cloudentflow-agenda", JSON.stringify({ mode, status: result.status, ...result.body }));
    return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
  }
};
