import { requireUser } from "../../_lib/auth.js";
import { assertSameOrigin, json } from "../../_lib/http.js";
import { disconnectDrive } from "../../_lib/google.js";

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request, env);
    const user = await requireUser(request, env);
    return json(await disconnectDrive(user.uid, env));
  } catch (error) {
    return json({ error: error.message || "Disconnessione non riuscita." }, error.status || 500);
  }
}
