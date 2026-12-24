import { setTimeout as delay } from "node:timers/promises";

export function isTransientNeonError(error) {
  const code = String(error?.code || error?.sourceError?.cause?.code || error?.cause?.code || "");
  if (/^(08[A-Z0-9]{3}|57P0[123]|53300|40001|40P01|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/.test(code)) return true;
  return error?.name === "NeonDbError" &&
    /error connecting to database|http status (429|50[234])|fetch failed|timed out|network error/i.test(error.message);
}

// Use for reads and writes that are safe to repeat with identical inputs.
export async function retryNeonOperation(operation) {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (attempt >= 2 || !isTransientNeonError(error)) throw error;
      await delay((200 << attempt) + Math.floor(Math.random() * 100));
    }
  }
}
