export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

export function redirect(url, status = 302) {
  return Response.redirect(url, status);
}

export function appOrigin(env) {
  const value = env.APP_ORIGIN;
  if (!value) throw new Error("APP_ORIGIN non configurato.");
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    throw new Error("APP_ORIGIN deve usare HTTPS in produzione.");
  }
  return parsed.origin;
}

export function assertSameOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== appOrigin(env)) {
    throw new Error("Origine della richiesta non autorizzata.");
  }
}

export async function readJson(request, maxBytes = 5_000_000) {
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > maxBytes) throw new Error("Richiesta troppo grande.");
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) throw new Error("Richiesta troppo grande.");
  try { return JSON.parse(text); }
  catch { throw new Error("JSON della richiesta non valido."); }
}
