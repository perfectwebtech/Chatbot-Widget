import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { after, before, describe, it } from "node:test";
import { createGateway } from "./server.mjs";

const ORIGIN = "https://www.example.com";
let clock = Date.UTC(2026, 0, 1);
const upstreamCalls = [];

const gateway = createGateway({
  secret: "0123456789abcdef0123456789abcdef",
  allowedOrigins: [ORIGIN],
  ratePerMinute: 3,
  tokenTtlSeconds: 60,
  now: () => clock,
  fetch: async (url, init) => {
    upstreamCalls.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify([{ text: "hi" }]), {
      headers: { "Content-Type": "application/json" },
    });
  },
});

let server;
let base;
before(async () => {
  server = createServer((req, res) => gateway.handle(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (path, { origin = ORIGIN, token, body, ip } = {}) =>
  fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ip ? { "X-Forwarded-For": ip } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("gateway", () => {
  it("rejects requests from unknown origins", async () => {
    const res = await post("/token", { origin: "https://evil.example" });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  });

  it("issues a token bound to a generated sender and the origin", async () => {
    const res = await post("/token");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
    const data = await res.json();
    assert.match(data.sender, /^[0-9a-f-]{36}$/);
    assert.equal(data.expiresAt, clock + 60_000);
    assert.deepEqual(gateway.verifyToken(data.token, ORIGIN)?.sub, data.sender);
    assert.equal(gateway.verifyToken(data.token, "https://other.example"), null);
  });

  it("forwards with the sender pinned to the token and streams the upstream body", async () => {
    const { token, sender } = await (await post("/token")).json();
    const res = await post("/webhooks/rest/webhook?stream=true", {
      token,
      body: { sender: "someone-else", message: "hello", metadata: { page: "/x" } },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), [{ text: "hi" }]);
    const call = upstreamCalls.at(-1);
    assert.equal(call.url, "http://127.0.0.1:5005/webhooks/rest/webhook?stream=true");
    assert.equal(call.body.sender, sender);
    assert.equal(call.body.message, "hello");
    assert.equal(call.body.metadata.page, "/x");
    assert.equal(call.body.metadata.origin, ORIGIN);
  });

  it("rejects missing, tampered and expired tokens", async () => {
    assert.equal((await post("/webhooks/rest/webhook", { body: { message: "x" } })).status, 401);
    const { token } = await (await post("/token")).json();
    const [payload, sig] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ sub: "admin", origin: ORIGIN, exp: 9e9 })).toString("base64url")}.${sig}`;
    assert.equal(
      (await post("/webhooks/rest/webhook", { token: forged, body: { message: "x" } })).status,
      401,
    );
    assert.equal(
      (await post("/webhooks/rest/webhook", { token: `${payload}.AAAA`, body: { message: "x" } }))
        .status,
      401,
    );
    clock += 61_000;
    assert.equal(
      (await post("/webhooks/rest/webhook", { token, body: { message: "x" } })).status,
      401,
    );
  });

  it("refreshes a valid token keeping the sender id", async () => {
    const first = await (await post("/token")).json();
    clock += 30_000;
    const second = await (await post("/token", { token: first.token })).json();
    assert.equal(second.sender, first.sender);
    assert.notEqual(second.token, first.token);
    assert.equal(second.expiresAt, clock + 60_000);
  });

  it("rate-limits per sender and rejects oversized or malformed bodies", async () => {
    clock += 120_000;
    const { token } = await (await post("/token", { ip: "10.0.0.9" })).json();
    const statuses = [];
    for (let i = 0; i < 4; i += 1) {
      statuses.push(
        (await post("/webhooks/rest/webhook", { token, body: { message: "m" }, ip: "10.0.0.9" }))
          .status,
      );
    }
    assert.deepEqual(statuses, [200, 200, 200, 429]);

    clock += 60_000;
    assert.equal(
      (await post("/webhooks/rest/webhook", { token, body: { message: 5 }, ip: "10.0.0.9" }))
        .status,
      400,
    );
    const big = await post("/webhooks/rest/webhook", {
      token,
      body: { message: "x".repeat(20_000) },
      ip: "10.0.0.9",
    });
    assert.equal(big.status, 413);
  });
});

describe("multi-tenant gateway", () => {
  const ACME = "https://acme.example";
  const multi = createGateway({
    secret: "fedcba9876543210fedcba9876543210",
    allowedOrigins: [ORIGIN],
    publicUrl: "https://chat.example.com/",
    tenants: {
      default: {},
      acme: {
        rasaUrl: "http://acme-rasa:5005/",
        allowedOrigins: [ACME],
        config: { botName: "Acme Bot", primaryColor: "#ff6600" },
      },
    },
    fetch: async (url) =>
      new Response(JSON.stringify([{ text: `from ${url}` }]), {
        headers: { "Content-Type": "application/json" },
      }),
  });
  let mserver;
  let mbase;
  before(async () => {
    mserver = createServer((req, res) => multi.handle(req, res));
    await new Promise((resolve) => mserver.listen(0, "127.0.0.1", resolve));
    mbase = `http://127.0.0.1:${mserver.address().port}`;
  });
  after(() => mserver.close());

  const call = (path, { method = "GET", origin, token, body } = {}) =>
    fetch(mbase + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(origin ? { Origin: origin } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it("serves tenant configuration with gateway URLs filled in, only to its origins", async () => {
    const res = await call("/config/acme", { origin: ACME });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      serverUrl: "https://chat.example.com/webhooks/rest/webhook",
      tokenUrl: "https://chat.example.com/token",
      botName: "Acme Bot",
      primaryColor: "#ff6600",
      widgetKey: "acme",
    });
    assert.equal((await call("/config/acme", { origin: ORIGIN })).status, 403);
    assert.equal((await call("/config/nope", { origin: ORIGIN })).status, 404);
    assert.equal((await call("/config/default", { origin: ORIGIN })).status, 200);
  });

  it("routes each tenant's messages to its own Rasa and rejects cross-tenant tokens", async () => {
    const acme = await (await call("/token?key=acme", { method: "POST", origin: ACME })).json();
    const sent = await call("/webhooks/rest/webhook", {
      method: "POST",
      origin: ACME,
      token: acme.token,
      body: { message: "hi" },
    });
    assert.equal(sent.status, 200);
    assert.deepEqual(await sent.json(), [
      { text: "from http://acme-rasa:5005/webhooks/rest/webhook" },
    ]);

    // the acme token is useless from the default tenant's origin
    const cross = await call("/webhooks/rest/webhook", {
      method: "POST",
      origin: ORIGIN,
      token: acme.token,
      body: { message: "hi" },
    });
    assert.equal(cross.status, 401);

    // refreshing with another tenant's key mints a new sender instead of reusing it
    const refreshed = await (
      await call("/token?key=acme", { method: "POST", origin: ACME, token: acme.token })
    ).json();
    assert.equal(refreshed.sender, acme.sender);
    const other = await (
      await call("/token", { method: "POST", origin: ORIGIN, token: acme.token })
    ).json();
    assert.notEqual(other.sender, acme.sender);
  });

  it("answers preflights for any tenant origin", async () => {
    const res = await fetch(`${mbase}/webhooks/rest/webhook`, {
      method: "OPTIONS",
      headers: { Origin: ACME, "Access-Control-Request-Method": "POST" },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), ACME);
    const denied = await fetch(`${mbase}/token`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(denied.status, 403);
  });
});

describe("file uploads", () => {
  const dir = mkdtempSync(join(tmpdir(), "cw-uploads-"));
  const gw = createGateway({
    secret: "0123456789abcdef0123456789abcdef",
    allowedOrigins: [ORIGIN],
    publicUrl: "https://files.example.com",
    uploadDir: dir,
    maxUploadBytes: 64,
    fetch: async () => new Response("[]", { headers: { "Content-Type": "application/json" } }),
  });
  let server;
  let base;
  before(async () => {
    server = createServer((req, res) => gw.handle(req, res));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const upload = async (token, content, name = "../notes.txt", type = "text/plain") => {
    const form = new FormData();
    form.append("sender", "ignored");
    form.append("file", new Blob([content], { type }), name);
    return fetch(`${base}/upload`, {
      method: "POST",
      headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
  };

  it("advertises the upload endpoint in the tenant config", async () => {
    const res = await fetch(`${base}/config/default`, { headers: { Origin: ORIGIN } });
    assert.deepEqual((await res.json()).upload, {
      url: "https://files.example.com/upload",
      maxBytes: 64,
    });
  });

  it("stores a file for an authenticated sender and serves it back as a download", async () => {
    assert.equal((await upload(null, "x")).status, 401);
    const { token } = await (
      await fetch(`${base}/token`, { method: "POST", headers: { Origin: ORIGIN } })
    ).json();
    const res = await upload(token, "hello there");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.name, "notes.txt"); // path components stripped
    assert.equal(body.size, 11);
    assert.match(
      body.url,
      /^https:\/\/files\.example\.com\/files\/default\/[0-9a-f-]{36}\/notes\.txt$/,
    );

    const served = await fetch(body.url.replace("https://files.example.com", base));
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "application/octet-stream"); // text is never rendered inline
    assert.match(served.headers.get("content-disposition"), /^attachment;/);
    assert.equal(await served.text(), "hello there");

    const id = body.url.split("/")[5];
    for (const probe of ["..%2F.meta.json", ".meta.json", "..%2F..%2Fnotes.txt"]) {
      assert.equal((await fetch(`${base}/files/default/${id}/${probe}`)).status, 404, probe);
    }
  });

  it("rejects files over the limit", async () => {
    const { token } = await (
      await fetch(`${base}/token`, { method: "POST", headers: { Origin: ORIGIN } })
    ).json();
    const res = await upload(token, "y".repeat(65));
    assert.equal(res.status, 413);
  });
});
