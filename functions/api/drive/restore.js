import { requireUser } from "../../_lib/auth.js";
import { json } from "../../_lib/http.js";
import { restoreFromDrive } from "../../_lib/google.js";

export async function onRequestGet({ request, env }) {
  try {
    const user = await requireUser(request, env);
    return json(await restoreFromDrive(user.uid, env));
  } catch (error) {
    return json({ error: error.message || "Ripristino non riuscito." }, error.status || 400);
  }
}
