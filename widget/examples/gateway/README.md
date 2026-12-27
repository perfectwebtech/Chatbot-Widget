# Auth gateway for the Rasa REST webhook

Rasa does not authenticate `/webhooks/rest/webhook`: the `token`/`jwt_key` settings in
`credentials.yml` only guard `/conversations` and `/model`. Anyone who can reach the webhook can
drive the bot and, by guessing a `sender` id, read or hijack another visitor's conversation.

`server.mjs` is a dependency-free Node gateway you can copy into your stack (or port to your
edge platform). It:

- issues short-lived HMAC tokens bound to a **sender id and the page origin** (`POST /token`),
- verifies the token on every webhook call and **pins `sender`** to the one in the token,
- enforces the **CORS allowlist**, a **body size limit** and **per-sender / per-IP rate limits**,
- forwards to Rasa, passing `?stream=true` responses through chunk by chunk,
- adds `origin` and `ip` to the message metadata so your action server can use them.

```bash
GATEWAY_SECRET="$(openssl rand -hex 32)" \
RASA_URL=http://127.0.0.1:5005 \
ALLOWED_ORIGINS=https://www.example.com \
node examples/gateway/server.mjs           # listens on :8080
```

Run its tests with `npm run test:gateway`.

## Widget configuration

```js
const gateway = "https://chat-gateway.example.com";
let session = await (await fetch(`${gateway}/token`, { method: "POST" })).json();

async function freshToken() {
  if (session.expiresAt - Date.now() < 60_000) {
    // refresh keeps the same sender id while the old token is still valid
    session = await (
      await fetch(`${gateway}/token`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.token}` },
      })
    ).json();
  }
  return session.token;
}

ChatbotWidget.init({
  serverUrl: `${gateway}/webhooks/rest/webhook`,
  senderId: session.sender,
  jwt: freshToken,
});
```

Tokens expire after 15 minutes by default; the widget calls `jwt()` before every request, so the
refresh happens transparently. Keep `GATEWAY_SECRET` out of the browser and rotate it by
restarting the gateway (all outstanding tokens become invalid).

## Hardening checklist

- Terminate TLS in front of the gateway; never expose Rasa's port directly.
- Set `ALLOWED_ORIGINS` to the exact page origins (scheme + host + port).
- Behind a load balancer, trust `X-Forwarded-For` only from that balancer.
- Replace the in-memory rate limiter with Redis when you run more than one instance.
- For logged-in users, mint the token from your app's session instead of `/token`, with `sub`
  set to the user id, so conversations are tied to accounts.
- Socket.IO: Rasa validates `jwt_key` tokens itself on the socket handshake; this gateway is for
  the REST channel.
