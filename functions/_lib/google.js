import { jwtVerify, createRemoteJWKSet } from "jose";
import { decryptSecret, encryptSecret } from "./crypto.js";

const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const BACKUP_NAME = "TIMEORA-backup.json";

export function oauthRedirectUri(env) {
  return `${new URL(env.APP_ORIGIN).origin}/api/drive/callback`;
}

export async function exchangeCode(code, verifier, env) {
  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: oauthRedirectUri(env),
    grant_type: "authorization_code",
    code_verifier: verifier
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error_description || data.error || "Scambio OAuth non riuscito.");
  return data;
}

export async function verifyGoogleIdentity(idToken, env, expectedNonce) {
  const { payload } = await jwtVerify(idToken, GOOGLE_JWKS, {
    audience: env.GOOGLE_CLIENT_ID,
    issuer: ["https://accounts.google.com", "accounts.google.com"]
  });
  if (!payload.sub || !payload.email || payload.email_verified !== true) {
    throw new Error("Identità Google non verificata.");
  }
  if (expectedNonce && payload.nonce !== expectedNonce) throw new Error("Nonce OAuth non valido.");
  return { sub: String(payload.sub), email: String(payload.email).toLowerCase() };
}

async function googleAccessToken(connection, env) {
  const refreshToken = await decryptSecret(
    connection.refresh_token_enc, connection.refresh_token_iv, env
  );
  const body = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: "refresh_token"
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) {
    const error = new Error(data.error_description || data.error || "Autorizzazione Google scaduta o revocata.");
    error.status = response.status === 400 ? 401 : 502;
    throw error;
  }
  if (data.refresh_token) {
    const encrypted = await encryptSecret(data.refresh_token, env);
    await env.DB.prepare(
      "UPDATE drive_connections SET refresh_token_enc=?, refresh_token_iv=?, updated_at=? WHERE firebase_uid=?"
    ).bind(encrypted.ciphertext, encrypted.iv, Date.now(), connection.firebase_uid).run();
  }
  return data.access_token;
}

async function driveRequest(accessToken, url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${accessToken}`, ...(options.headers || {}) }
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(body?.error?.message || `Google Drive API (${response.status}).`);
    error.status = response.status === 404 ? 404 : (response.status === 401 || response.status === 403 ? 401 : 502);
    throw error;
  }
  return response;
}

async function getConnection(uid, env) {
  return env.DB.prepare("SELECT * FROM drive_connections WHERE firebase_uid=?").bind(uid).first();
}

async function findBackupFile(accessToken) {
  const q = encodeURIComponent(`name='${BACKUP_NAME}' and trashed=false`);
  const fields = encodeURIComponent("files(id,name,mimeType,modifiedTime)");
  const response = await driveRequest(
    accessToken,
    `${DRIVE_API}/files?spaces=drive&pageSize=50&orderBy=modifiedTime%20desc&q=${q}&fields=${fields}`
  );
  const data = await response.json();
  return data.files?.[0] || null;
}

async function readFile(accessToken, fileId) {
  const response = await driveRequest(accessToken, `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`);
  return response.json();
}

async function resolveFile(connection, accessToken, env) {
  if (connection.drive_file_id) {
    try {
      const metaResponse = await driveRequest(
        accessToken,
        `${DRIVE_API}/files/${encodeURIComponent(connection.drive_file_id)}?fields=id,name,modifiedTime,trashed`
      );
      const meta = await metaResponse.json();
      if (meta?.id && meta.trashed !== true) return meta;
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  const found = await findBackupFile(accessToken);
  if (found) {
    await env.DB.prepare(
      "UPDATE drive_connections SET drive_file_id=?, updated_at=? WHERE firebase_uid=?"
    ).bind(found.id, Date.now(), connection.firebase_uid).run();
  }
  return found;
}

function validatePayload(payload) {
  if (!payload || payload.app !== "TIMEORA" || ![1, 2].includes(Number(payload.version)) || !Array.isArray(payload.entries)) {
    throw new Error("Formato del backup TIMEORA non valido.");
  }
  if (payload.entries.length > 100000) throw new Error("Il backup contiene troppi turni.");
  for (const entry of payload.entries) {
    if (!entry || typeof entry !== "object" ||
        typeof entry.id !== "string" || !entry.id || entry.id.length > 128 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(entry.date || "") ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.start || "") ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.end || "")) {
      throw new Error("Il backup contiene un turno non valido.");
    }
    const pause = Number(entry.pause || 0);
    if (!Number.isInteger(pause) || pause < 0 || pause > 1440) throw new Error("Pausa non valida nel backup.");
  }
  if (Number(payload.version) >= 2 && (!Number.isFinite(Number(payload.updatedAt)) || Number(payload.updatedAt) <= 0)) {
    throw new Error("Data di aggiornamento del backup non valida.");
  }
  return payload;
}

async function writeNewFile(accessToken, payload) {
  const boundary = `timeora_${crypto.randomUUID().replace(/-/g, "")}`;
  const metadata = { name: BACKUP_NAME, mimeType: "application/json", appProperties: { timeora: "backup-v2" } };
  const body = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(metadata),
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(payload),
    `--${boundary}--`,
    ""
  ].join("\r\n");
  const response = await driveRequest(accessToken, `${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,name,modifiedTime`, {
    method: "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body
  });
  return response.json();
}

async function updateFile(accessToken, fileId, payload) {
  const response = await driveRequest(
    accessToken,
    `${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media`,
    { method: "PATCH", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify(payload) }
  );
  return response.json().catch(() => ({}));
}

export async function driveStatus(uid, env) {
  const connection = await getConnection(uid, env);
  return connection ? {
    connected: true,
    googleEmail: connection.google_email,
    lastBackupAt: connection.last_backup_at ? new Date(connection.last_backup_at).toISOString() : null
  } : { connected: false, googleEmail: null, lastBackupAt: null };
}

export async function backupToDrive(uid, payload, force, env) {
  validatePayload(payload);
  const connection = await getConnection(uid, env);
  if (!connection) {
    const error = new Error("Google Drive non è collegato a questo account TIMEORA.");
    error.status = 409; throw error;
  }
  const accessToken = await googleAccessToken(connection, env);
  let file = await resolveFile(connection, accessToken, env);
  if (file) {
    let remote;
    try { remote = await readFile(accessToken, file.id); }
    catch (error) {
      if (error.status !== 404) throw error;
      file = null;
    }
    if (remote && !force) {
      const remoteTime = Number(remote.updatedAt || Date.parse(remote.exportedAt) || 0);
      const localTime = Number(payload.updatedAt || 0);
      if (remoteTime > localTime) {
        const error = new Error("Il backup Google Drive è più recente dei dati locali.");
        error.status = 409;
        error.remoteUpdatedAt = remoteTime;
        throw error;
      }
    }
  }
  if (file) await updateFile(accessToken, file.id, payload);
  else file = await writeNewFile(accessToken, payload);

  // Verifica reale post-scrittura: rilegge il contenuto dal file Drive.
  const verified = await readFile(accessToken, file.id);
  if (verified?.app !== "TIMEORA" || Number(verified.updatedAt) !== Number(payload.updatedAt)) {
    throw new Error("Verifica del backup su Google Drive non riuscita.");
  }
  const completedAt = Date.now();
  await env.DB.prepare(
    "UPDATE drive_connections SET drive_file_id=?, last_backup_at=?, updated_at=? WHERE firebase_uid=?"
  ).bind(file.id, completedAt, completedAt, uid).run();
  return { verified: true, fileName: BACKUP_NAME, fileId: file.id, lastBackupAt: new Date(completedAt).toISOString() };
}

export async function restoreFromDrive(uid, env) {
  const connection = await getConnection(uid, env);
  if (!connection) {
    const error = new Error("Google Drive non è collegato a questo account TIMEORA.");
    error.status = 409; throw error;
  }
  const accessToken = await googleAccessToken(connection, env);
  const file = await resolveFile(connection, accessToken, env);
  if (!file) {
    const error = new Error("Nessun file TIMEORA-backup.json trovato nel tuo Google Drive.");
    error.status = 404; throw error;
  }
  const backup = validatePayload(await readFile(accessToken, file.id));
  return { backup, modifiedTime: file.modifiedTime || null };
}

export async function disconnectDrive(uid, env) {
  const connection = await getConnection(uid, env);
  if (!connection) return { disconnected: true };
  const refreshToken = await decryptSecret(connection.refresh_token_enc, connection.refresh_token_iv, env);
  const response = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: refreshToken })
  });
  if (!response.ok && response.status !== 400 && response.status !== 401) {
    const error = new Error("Google non ha confermato la revoca. Il collegamento è stato mantenuto: riprova.");
    error.status = 502; throw error;
  }
  // Google può rispondere 400/401 se l'utente aveva già revocato il consenso:
  // in questo caso il token non è più valido e rimuoviamo comunque l'associazione locale.
  await env.DB.prepare("DELETE FROM drive_connections WHERE firebase_uid=?").bind(uid).run();
  return { disconnected: true, revoked: response.ok, alreadyRevoked: !response.ok };
}
