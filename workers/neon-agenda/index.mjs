import { tickNeonInstagramAgenda } from "../../lib/neon-instagram-worker.js";

const TRIGGER_NAME = "cloudentflow-agenda";

export default {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method !== "POST" || path !== "/tick") return new Response(null, { status: 404 });
    // The Neon Functions proxy strips all client-supplied x-neon-* headers.
    const invocationId = request.headers.get("x-neon-trigger-invocation-id");
    if (!invocationId) return new Response(null, { status: 401 });
    const event = await request.json().catch(() => null);
    if (event?.version !== 1 || event.invocation_id !== invocationId ||
        event.trigger?.type !== "schedule" || event.trigger.name !== TRIGGER_NAME ||
        !Number.isFinite(Date.parse(event.data?.scheduled_at))) {
      return new Response(null, { status: 401 });
    }

    const mode = process.env.CF_NEON_AGENDA_DIAGNOSE === "true" ? "diagnose" : "run";
    const result = await tickNeonInstagramAgenda(mode);
    console.log("cloudentflow-agenda", JSON.stringify({ mode, status: result.status, ...result.body }));
    return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
  }
};
