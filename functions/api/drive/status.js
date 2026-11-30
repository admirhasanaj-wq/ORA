import { requireUser } from "../../_lib/auth.js";
import { json } from "../../_lib/http.js";
import { driveStatus } from "../../_lib/google.js";

export async function onRequestGet({ request, env }) {
  try {
    const user = await requireUser(request, env);
    return json(await driveStatus(user.uid, env));
  } catch (error) {
    return json({ error: error.message || "Errore di autenticazione." }, error.status || 500);
  }
}
