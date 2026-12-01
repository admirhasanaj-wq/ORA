import { requireUser } from "../../_lib/auth.js";
import { assertSameOrigin, json } from "../../_lib/http.js";
import { base64Url, randomToken, sha256 } from "../../_lib/crypto.js";
import { oauthRedirectUri } from "../../_lib/google.js";

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request, env);
    const user = await requireUser(request, env);
    if (!user.email || !user.emailVerified) return json({ error: "L'account Google ORE deve avere un indirizzo email verificato." }, 403);
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new Error("Credenziali Google OAuth non configurate.");

    const state = randomToken(32);
    const nonce = randomToken(24);
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const expiresAt = Date.now() + 10 * 60 * 1000;

    await env.DB.prepare("DELETE FROM oauth_states WHERE expires_at < ?").bind(Date.now()).run();
    await env.DB.prepare(
      "INSERT INTO oauth_states (state_hash,firebase_uid,firebase_email,nonce,code_verifier,expires_at) VALUES (?,?,?,?,?,?)"
    ).bind(await sha256(state), user.uid, user.email, nonce, verifier, expiresAt).run();

    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: oauthRedirectUri(env),
      response_type: "code",
      scope: "openid email profile https://www.googleapis.com/auth/drive.file",
      access_type: "offline",
      prompt: "consent",
      login_hint: user.email,
      include_granted_scopes: "true",
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256"
    }).toString();
    return json({ authorizationUrl: url.toString() });
  } catch (error) {
    return json({ error: error.message || "Impossibile avviare OAuth." }, error.status || 500);
  }
}
