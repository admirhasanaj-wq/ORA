import { requireUser } from "../../_lib/auth.js";
import { assertSameOrigin, json, readJson } from "../../_lib/http.js";
import { backupToDrive } from "../../_lib/google.js";

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request, env);
    const user = await requireUser(request, env);
    const body = await readJson(request);
    if (!body || typeof body !== "object" || !body.payload) return json({ error: "Payload backup mancante." }, 400);
    const result = await backupToDrive(user.uid, body.payload, body.force === true, env);
    return json(result);
  } catch (error) {
    const response = { error: error.message || "Backup non riuscito." };
    if (error.remoteUpdatedAt) response.remoteUpdatedAt = error.remoteUpdatedAt;
    return json(response, error.status || 400);
  }
}
