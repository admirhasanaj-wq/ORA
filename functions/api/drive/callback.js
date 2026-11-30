import { encryptSecret, sha256 } from "../../_lib/crypto.js";
import { appOrigin, redirect } from "../../_lib/http.js";
import { exchangeCode, verifyGoogleIdentity } from "../../_lib/google.js";

function errorRedirect(env, reason) {
  const url = new URL("/", appOrigin(env));
  url.searchParams.set("drive", "error");
  url.searchParams.set("reason", String(reason || "oauth_failed").slice(0, 120));
  return redirect(url.toString());
}

export async function onRequestGet({ request, env }) {
  try {
    const incoming = new URL(request.url);
    const state = incoming.searchParams.get("state");
    const code = incoming.searchParams.get("code");
    if (incoming.searchParams.get("error")) return errorRedirect(env, incoming.searchParams.get("error"));
    if (!state || !code) return errorRedirect(env, "missing_oauth_parameters");

    const stateHash = await sha256(state);
    const row = await env.DB.prepare("SELECT * FROM oauth_states WHERE state_hash=? AND expires_at>?")
      .bind(stateHash, Date.now()).first();
    if (!row) return errorRedirect(env, "invalid_or_expired_state");
    await env.DB.prepare("DELETE FROM oauth_states WHERE state_hash=?").bind(stateHash).run();

    const tokens = await exchangeCode(code, row.code_verifier, env);
    if (!tokens.id_token) throw new Error("Google non ha restituito un ID token.");
    const identity = await verifyGoogleIdentity(tokens.id_token, env, row.nonce);
    if (identity.email !== String(row.firebase_email).toLowerCase()) {
      throw new Error("L'account Google autorizzato non corrisponde all'account Google usato per accedere a TIMEORA.");
    }
    if (!tokens.refresh_token && !await env.DB.prepare("SELECT firebase_uid FROM drive_connections WHERE firebase_uid=? AND google_sub=?")
      .bind(row.firebase_uid, identity.sub).first()) {
      throw new Error("Google non ha restituito un refresh token. Riprova collegando l'account e accettando il consenso.");
    }

    const linkedElsewhere = await env.DB.prepare("SELECT firebase_uid FROM drive_connections WHERE google_sub=? AND firebase_uid<>?")
      .bind(identity.sub, row.firebase_uid).first();
    if (linkedElsewhere) throw new Error("Questo account Google è già associato a un altro account TIMEORA.");

    const existing = await env.DB.prepare("SELECT * FROM drive_connections WHERE firebase_uid=?")
      .bind(row.firebase_uid).first();
    if (existing && existing.google_sub !== identity.sub) {
      throw new Error("Scollega prima l'account Google attualmente associato a TIMEORA.");
    }

    let encrypted = existing ? {
      ciphertext: existing.refresh_token_enc,
      iv: existing.refresh_token_iv
    } : null;
    if (tokens.refresh_token) encrypted = await encryptSecret(tokens.refresh_token, env);
    if (!encrypted) throw new Error("Refresh token mancante: autorizzazione non salvata.");

    await env.DB.prepare(`
      INSERT INTO drive_connections
        (firebase_uid,google_sub,google_email,refresh_token_enc,refresh_token_iv,drive_file_id,last_backup_at,created_at,updated_at)
      VALUES (?,?,?,?,?,NULL,NULL,?,?)
      ON CONFLICT(firebase_uid) DO UPDATE SET
        google_sub=excluded.google_sub,
        google_email=excluded.google_email,
        refresh_token_enc=excluded.refresh_token_enc,
        refresh_token_iv=excluded.refresh_token_iv,
        updated_at=excluded.updated_at
    `).bind(row.firebase_uid, identity.sub, identity.email, encrypted.ciphertext, encrypted.iv, Date.now(), Date.now()).run();

    const url = new URL("/", appOrigin(env));
    url.searchParams.set("drive", "connected");
    return redirect(url.toString());
  } catch (error) {
    console.error("TIMEORA Google OAuth callback:", error.message);
    return errorRedirect(env, error.message || "oauth_failed");
  }
}
