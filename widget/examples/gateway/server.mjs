/**
 * Reference auth + configuration gateway for the Rasa REST webhook. Zero dependencies (Node ≥ 20).
 *
 * Rasa never authenticates `/webhooks/rest/webhook`, so anyone who finds the URL can
 * drive the bot and read any conversation whose sender id they guess. Put this in
 * front of it:
 *
 *   browser ──► gateway ──► rasa (one per tenant)
 *
 *   GET  /config/{key}                 widget configuration for a tenant (remote config)
 *   POST /token?key={key}              issue / refresh a short-lived session token
 *   POST /webhooks/rest/webhook        verify the token, pin `sender`, rate-limit, forward
 *
 * Token = base64url(JSON{sub, key, origin, exp}) + "." + base64url(HMAC-SHA256(secret, payload)).
 * It is bound to the sender id, the tenant key and the page origin, expires after
 * TOKEN_TTL_SECONDS, and is sent by the widget as `Authorization: Bearer …`
 * (`tokenUrl` does all of this automatically; see README.md).
 *
 * Environment:
 *   GATEWAY_SECRET      required, ≥ 32 random bytes (hex/base64), rotate by restarting
 *   TENANTS_FILE        optional JSON: { "<key>": { "rasaUrl", "allowedOrigins", "config" } }
 *   RASA_URL            default upstream (http://127.0.0.1:5005), used by tenants without one
 *   ALLOWED_ORIGINS     comma-separated default origins, used by tenants without their own
 *   PUBLIC_URL          this gateway's public origin, used to fill serverUrl/tokenUrl in configs
 *   UPLOAD_DIR          enable file uploads (POST /upload, GET /files/…) stored under this directory
 *   MAX_UPLOAD_BYTES    default 10485760 (10 MB)
 *   PORT                default 8080
 *   TOKEN_TTL_SECONDS   default 900
 *   RATE_PER_MINUTE     per sender, default 30; per IP is 4× that
 *   MAX_BODY_BYTES      default 16384
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join, resolve } from "node:path";

const DEFAULT_TENANT = "default";

export function createGateway(options = {}) {
  const envOrigins = (process.env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const config = {
    secret: options.secret ?? process.env.GATEWAY_SECRET,
    rasaUrl: stripSlash(options.rasaUrl ?? process.env.RASA_URL ?? "http://127.0.0.1:5005"),
    allowedOrigins: options.allowedOrigins ?? envOrigins,
    publicUrl: options.publicUrl ?? process.env.PUBLIC_URL ?? null,
    uploadDir: options.uploadDir ?? process.env.UPLOAD_DIR ?? null,
    maxUploadBytes: Number(
      options.maxUploadBytes ?? process.env.MAX_UPLOAD_BYTES ?? 10 * 1024 * 1024,
    ),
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

  /* ---------- tenants ---------- */
  const rawTenants =
    options.tenants ??
    (process.env.TENANTS_FILE
      ? JSON.parse(readFileSync(process.env.TENANTS_FILE, "utf8"))
      : { [DEFAULT_TENANT]: {} });
  const tenants = new Map();
  for (const [key, tenant] of Object.entries(rawTenants)) {
    if (!/^[\w-]{1,64}$/.test(key)) throw new Error(`invalid tenant key "${key}"`);
    const origins = tenant.allowedOrigins ?? config.allowedOrigins;
    if (!Array.isArray(origins) || origins.length === 0) {
      throw new Error(`tenant "${key}" needs allowedOrigins (or set ALLOWED_ORIGINS)`);
    }
    tenants.set(key, {
      key,
      rasaUrl: stripSlash(tenant.rasaUrl ?? config.rasaUrl),
      allowedOrigins: origins,
      config: tenant.config && typeof tenant.config === "object" ? tenant.config : {},
    });
  }
  if (tenants.size === 0) throw new Error("at least one tenant is required");
  if (config.uploadDir) {
    config.uploadDir = resolve(config.uploadDir);
    mkdirSync(config.uploadDir, { recursive: true });
  }
  const allOrigins = new Set([...tenants.values()].flatMap((t) => t.allowedOrigins));
  const tenantFor = (key) => tenants.get(key ?? DEFAULT_TENANT) ?? null;

  /* ---------- tokens ---------- */
  const b64url = (buf) => Buffer.from(buf).toString("base64url");
  const sign = (payload) => createHmac("sha256", config.secret).update(payload).digest();

  function issueToken(sub, origin, key = DEFAULT_TENANT) {
    const exp = Math.floor(config.now() / 1000) + config.tokenTtlSeconds;
    const payload = b64url(JSON.stringify({ sub, key, origin, exp }));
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
    const tenant = tenantFor(claims.key);
    if (!tenant || !tenant.allowedOrigins.includes(origin)) return null;
    return { ...claims, key: tenant.key };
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
  function cors(req, res, origins) {
    const origin = req.headers.origin;
    if (!origin || !origins.includes(origin)) return false;
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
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
          resolve(Buffer.concat(chunks));
        }
      });
      req.on("error", reject);
    });
  }

  const clientIp = (req) =>
    (req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "?";

  function publicUrl(req) {
    if (config.publicUrl) return stripSlash(config.publicUrl);
    const proto = (req.headers["x-forwarded-proto"] ?? "http").split(",")[0].trim();
    return `${proto}://${req.headers.host}`;
  }

  function serveFile(req, res, url) {
    const match = /^\/files\/([\w-]+)\/([0-9a-f-]{36})\/([^/]+)$/.exec(url.pathname);
    if (!config.uploadDir || !match) return json(res, 404, { error: "not found" });
    const [, tenantKey, id, encodedName] = match;
    let decoded;
    try {
      decoded = decodeURIComponent(encodedName);
    } catch {
      return json(res, 404, { error: "not found" });
    }
    const name = safeFileName(decoded);
    if (name !== decoded) return json(res, 404, { error: "not found" });
    const dir = join(config.uploadDir, tenantKey, id);
    const file = join(dir, name);
    if (!file.startsWith(config.uploadDir)) return json(res, 404, { error: "not found" });
    let stat;
    let meta = {};
    try {
      stat = statSync(file);
      meta = JSON.parse(readFileSync(join(dir, ".meta.json"), "utf8"));
    } catch {
      return json(res, 404, { error: "not found" });
    }
    const type = /^image\/(png|jpe?g|gif|webp)$/.test(meta.type ?? "")
      ? meta.type
      : "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=3600",
    });
    createReadStream(file).pipe(res);
  }

  function readBearer(req) {
    const header = req.headers.authorization ?? "";
    return header.startsWith("Bearer ") ? header.slice(7) : null;
  }

  /* ---------- handler ---------- */
  async function handle(req, res) {
    const url = new URL(req.url, "http://gateway");
    const origin = req.headers.origin;

    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true });
    if (req.method === "GET" && url.pathname.startsWith("/files/")) return serveFile(req, res, url);

    // Resolve the tenant: from the path (/config/{key}), the query (?key=) or, later, the token.
    const configMatch = /^\/config\/([\w-]+)$/.exec(url.pathname);
    const isWebhook = url.pathname === "/webhooks/rest/webhook";
    const keyHint = configMatch?.[1] ?? url.searchParams.get("key") ?? undefined;
    // the webhook learns its tenant from the token; other routes default to "default"
    let tenant = keyHint !== undefined || !isWebhook ? tenantFor(keyHint) : null;

    if (req.method === "OPTIONS") {
      // Preflights carry no token, so accept any tenant's origin here; the real request re-checks.
      res.writeHead(cors(req, res, tenant ? tenant.allowedOrigins : [...allOrigins]) ? 204 : 403);
      res.end();
      return;
    }
    if (!tenant && !isWebhook) return json(res, 404, { error: "unknown tenant" });
    if (!cors(req, res, tenant ? tenant.allowedOrigins : [...allOrigins])) {
      return json(res, 403, { error: "origin not allowed" });
    }

    const ip = clientIp(req);
    if (!allow(`ip:${ip}`, config.ratePerMinute * 4)) {
      return json(res, 429, { error: "too many requests" });
    }

    if (configMatch) {
      if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
      const base = publicUrl(req);
      return json(res, 200, {
        serverUrl: `${base}/webhooks/rest/webhook`,
        tokenUrl: `${base}/token`,
        ...(config.uploadDir
          ? { upload: { url: `${base}/upload`, maxBytes: config.maxUploadBytes } }
          : {}),
        ...tenant.config,
        widgetKey: tenant.key,
      });
    }
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });

    if (url.pathname === "/upload") {
      if (!config.uploadDir) return json(res, 404, { error: "uploads disabled" });
      const claims = verifyToken(readBearer(req), origin);
      if (!claims) return json(res, 401, { error: "invalid or expired token" });
      tenant = tenantFor(claims.key);
      if (!cors(req, res, tenant.allowedOrigins)) {
        return json(res, 403, { error: "origin not allowed" });
      }
      if (!allow(`upload:${claims.sub}`, Math.max(1, Math.floor(config.ratePerMinute / 3)))) {
        return json(res, 429, { error: "too many requests" });
      }
      let bytes;
      try {
        bytes = await readBody(req, config.maxUploadBytes + 4096);
      } catch (error) {
        return json(res, error.status ?? 400, { error: error.message });
      }
      const part = parseMultipartFile(req.headers["content-type"] ?? "", bytes);
      if (!part)
        return json(res, 400, { error: "multipart/form-data with a `file` part required" });
      if (part.data.length > config.maxUploadBytes) {
        return json(res, 413, { error: "file too large" });
      }
      const id = randomUUID();
      const name = safeFileName(part.filename);
      const dir = join(config.uploadDir, tenant.key, id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), part.data);
      writeFileSync(
        join(dir, ".meta.json"),
        JSON.stringify({ type: part.contentType, sender: claims.sub, uploadedAt: config.now() }),
      );
      const fileUrl = `${publicUrl(req)}/files/${tenant.key}/${id}/${encodeURIComponent(name)}`;
      return json(res, 200, { url: fileUrl, name, size: part.data.length });
    }

    let raw;
    try {
      raw = await readBody(req, config.maxBodyBytes);
    } catch (error) {
      return json(res, error.status ?? 400, { error: error.message });
    }
    let body = {};
    if (raw.length) {
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        return json(res, 400, { error: "invalid JSON" });
      }
    }

    if (url.pathname === "/token") {
      // Refreshing: a valid, unexpired token for this tenant keeps its sender id. Otherwise mint one.
      const previous = verifyToken(readBearer(req), origin);
      const sender = previous && previous.key === tenant.key ? previous.sub : randomUUID();
      return json(res, 200, issueToken(sender, origin, tenant.key));
    }

    if (url.pathname === "/webhooks/rest/webhook") {
      const claims = verifyToken(readBearer(req), origin);
      if (!claims) return json(res, 401, { error: "invalid or expired token" });
      tenant = tenantFor(claims.key);
      if (!cors(req, res, tenant.allowedOrigins)) {
        return json(res, 403, { error: "origin not allowed" });
      }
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
          tenant: tenant.key,
        },
      });
      const stream = url.searchParams.get("stream") === "true" ? "?stream=true" : "";
      const upstreamUrl = `${tenant.rasaUrl}/webhooks/rest/webhook${stream}`;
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

  return { handle, issueToken, verifyToken, config, tenants };
}

function stripSlash(url) {
  return String(url).replace(/\/$/, "");
}

/** Keep a user-supplied file name harmless: no paths, no control characters, bounded length. */
export function safeFileName(input) {
  const base = basename(String(input ?? "file")).replace(/[\p{Cc}"\\/:*?<>|]/gu, "_");
  const trimmed = base.replace(/^\.+/, "").slice(0, 120);
  return trimmed || "file";
}

/**
 * Extract the first `file` part of a multipart/form-data body. Dependency-free and
 * deliberately simple: one file per request, everything buffered.
 */
export function parseMultipartFile(contentType, body) {
  const boundaryMatch = /boundary="?([^";]+)"?/i.exec(contentType);
  if (!/multipart\/form-data/i.test(contentType) || !boundaryMatch) return null;
  const boundary = Buffer.from(`--${boundaryMatch[1]}`);
  let position = body.indexOf(boundary);
  while (position !== -1) {
    const start = position + boundary.length;
    if (body.subarray(start, start + 2).toString() === "--") break;
    const headerEnd = body.indexOf("\r\n\r\n", start);
    if (headerEnd === -1) break;
    const headers = body.subarray(start, headerEnd).toString("utf8");
    const next = body.indexOf(boundary, headerEnd + 4);
    if (next === -1) break;
    const data = body.subarray(headerEnd + 4, next - 2); // strip the CRLF before the boundary
    const disposition =
      /content-disposition:[^\n]*;\s*name="([^"]*)"(?:;\s*filename="([^"]*)")?/i.exec(headers);
    if (disposition && disposition[1] === "file") {
      const type = /content-type:\s*([^\r\n;]+)/i.exec(headers)?.[1]?.trim();
      return {
        filename: disposition[2] ?? "file",
        contentType: type || "application/octet-stream",
        data,
      };
    }
    position = next;
  }
  return null;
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
    console.error(`gateway on :${port} → ${[...gateway.tenants.keys()].join(", ")}`);
  });
}
