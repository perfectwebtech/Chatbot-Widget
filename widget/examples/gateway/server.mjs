/**
 * Reference auth gateway for the Rasa REST webhook. Zero dependencies (Node ≥ 20).
 *
 * Rasa never authenticates `/webhooks/rest/webhook`, so anyone who finds the URL can
 * drive the bot and read any conversation whose sender id they guess. Put this in
 * front of it:
 *
 *   browser ──► gateway (/token, /webhooks/rest/webhook) ──► rasa
 *
 *   POST /token                       issue a short-lived token for a fresh (or given) sender id
 *   POST /webhooks/rest/webhook       verify the token, pin `sender` to it, rate-limit, forward
 *
 * Token = base64url(JSON{sub, origin, exp}) + "." + base64url(HMAC-SHA256(secret, payload)).
 * It is bound to the sender id and the page origin, expires after TOKEN_TTL_SECONDS, and is
 * sent by the widget as `Authorization: Bearer …` (config `jwt`). See README.md for the
 * matching widget snippet.
 *
 * Environment:
 *   GATEWAY_SECRET      required, ≥ 32 random bytes (hex/base64), rotate by restarting
 *   RASA_URL            default http://127.0.0.1:5005
 *   ALLOWED_ORIGINS     comma-separated page origins, e.g. https://www.example.com
 *   PORT                default 8080
 *   TOKEN_TTL_SECONDS   default 900
 *   RATE_PER_MINUTE     per sender, default 30; per IP is 4× that
 *   MAX_BODY_BYTES      default 16384
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

export function createGateway(options = {}) {
  const config = {
    secret: options.secret ?? process.env.GATEWAY_SECRET,
    rasaUrl: (options.rasaUrl ?? process.env.RASA_URL ?? "http://127.0.0.1:5005").replace(
      /\/$/,
      "",
    ),
    allowedOrigins:
      options.allowedOrigins ??
      (process.env.ALLOWED_ORIGINS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    tokenTtlSeconds: Number(options.tokenTtlSeconds ?? process.env.TOKEN_TTL_SECONDS ?? 900),
    ratePerMinute: Number(options.ratePerMinute ?? process.env.RATE_PER_MINUTE ?? 30),
    maxBodyBytes: Number(options.maxBodyBytes ?? process.env.MAX_BODY_BYTES ?? 16384),
    upstreamTimeoutMs: Number(options.upstreamTimeoutMs ?? 60_000),
    now: options.now ?? (() => Date.now()),
    fetch: options.fetch ?? globalThis.fetch,
  };
  if (!config.secret || config.secret.length < 32) {
    throw new Error("GATEWAY_SECRET must be set to at least 32 characters");
  }
  if (config.allowedOrigins.length === 0) {
    throw new Error("ALLOWED_ORIGINS must list at least one page origin");
  }

  /* ---------- tokens ---------- */
  const b64url = (buf) => Buffer.from(buf).toString("base64url");
  const sign = (payload) => createHmac("sha256", config.secret).update(payload).digest();

  function issueToken(sub, origin) {
    const exp = Math.floor(config.now() / 1000) + config.tokenTtlSeconds;
    const payload = b64url(JSON.stringify({ sub, origin, exp }));
    return { token: `${payload}.${b64url(sign(payload))}`, sender: sub, expiresAt: exp * 1000 };
  }

  function verifyToken(token, origin) {
    if (typeof token !== "string") return null;
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return null;
    const expected = sign(payload);
    const given = Buffer.from(signature, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let claims;
    try {
      claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (typeof claims.sub !== "string" || claims.origin !== origin) return null;
    if (typeof claims.exp !== "number" || claims.exp * 1000 < config.now()) return null;
    return claims;
  }

  /* ---------- rate limiting (fixed window, in memory) ---------- */
  const buckets = new Map();
  function allow(key, limit) {
    const minute = Math.floor(config.now() / 60_000);
    const entry = buckets.get(key);
    if (!entry || entry.minute !== minute) {
      buckets.set(key, { minute, count: 1 });
      if (buckets.size > 50_000) buckets.clear(); // crude memory cap
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  }

  /* ---------- http helpers ---------- */
  function cors(req, res) {
    const origin = req.headers.origin;
    if (!origin || !config.allowedOrigins.includes(origin)) return false;
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Max-Age", "600");
    return true;
  }

  function json(res, status, body) {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let tooLarge = false;
      const chunks = [];
      req.on("data", (chunk) => {
        if (tooLarge) return;
        size += chunk.length;
        if (size > limit) {
          // keep draining so the 413 reaches the client instead of a reset connection
          tooLarge = true;
          chunks.length = 0;
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (tooLarge) {
          reject(Object.assign(new Error("payload too large"), { status: 413 }));
        } else {
          resolve(Buffer.concat(chunks).toString("utf8"));
        }
      });
      req.on("error", reject);
    });
  }

  const clientIp = (req) =>
    (req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "?";

  /* ---------- handler ---------- */
  async function handle(req, res) {
    const url = new URL(req.url, "http://gateway");
    const origin = req.headers.origin;
    const allowed = cors(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(allowed ? 204 : 403);
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true });
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!allowed) return json(res, 403, { error: "origin not allowed" });

    const ip = clientIp(req);
    if (!allow(`ip:${ip}`, config.ratePerMinute * 4)) {
      return json(res, 429, { error: "too many requests" });
    }

    let raw;
    try {
      raw = await readBody(req, config.maxBodyBytes);
    } catch (error) {
      return json(res, error.status ?? 400, { error: error.message });
    }
    let body = {};
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        return json(res, 400, { error: "invalid JSON" });
      }
    }

    if (url.pathname === "/token") {
      // Refreshing: a valid, unexpired token keeps its sender id. Otherwise mint a new one.
      const previous = verifyToken(readBearer(req), origin);
      const sender = previous?.sub ?? randomUUID();
      return json(res, 200, issueToken(sender, origin));
    }

    if (url.pathname === "/webhooks/rest/webhook") {
      const claims = verifyToken(readBearer(req), origin);
      if (!claims) return json(res, 401, { error: "invalid or expired token" });
      if (!allow(`sender:${claims.sub}`, config.ratePerMinute)) {
        return json(res, 429, { error: "too many requests" });
      }
      if (typeof body.message !== "string" || body.message.length === 0) {
        return json(res, 400, { error: "message required" });
      }
      // The sender id always comes from the token, never from the client body.
      const upstreamBody = JSON.stringify({
        sender: claims.sub,
        message: body.message.slice(0, 4000),
        metadata: {
          ...(body.metadata && typeof body.metadata === "object" ? body.metadata : {}),
          origin,
          ip,
        },
      });
      const upstreamUrl = `${config.rasaUrl}/webhooks/rest/webhook${url.search}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.upstreamTimeoutMs);
      try {
        const upstream = await config.fetch(upstreamUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: req.headers.accept ?? "application/json",
          },
          body: upstreamBody,
          signal: controller.signal,
        });
        res.writeHead(upstream.status, {
          "Content-Type": upstream.headers.get("content-type") ?? "application/json",
          "Cache-Control": "no-store",
        });
        if (!upstream.body) {
          res.end();
          return;
        }
        // Stream through so `?stream=true` token chunks reach the browser as they arrive.
        for await (const chunk of upstream.body) res.write(chunk);
        res.end();
      } catch (error) {
        json(res, 502, {
          error: error.name === "AbortError" ? "upstream timeout" : "upstream error",
        });
      } finally {
        clearTimeout(timer);
      }
      return;
    }

    json(res, 404, { error: "not found" });
  }

  function readBearer(req) {
    const header = req.headers.authorization ?? "";
    return header.startsWith("Bearer ") ? header.slice(7) : null;
  }

  return { handle, issueToken, verifyToken, config };
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const gateway = createGateway();
  const port = Number(process.env.PORT ?? 8080);
  createServer((req, res) => {
    gateway.handle(req, res).catch((error) => {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  }).listen(port, () => {
    console.error(`gateway on :${port} → ${gateway.config.rasaUrl}`);
  });
}
