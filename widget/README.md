# Chatbot Widget 2.0

Embeddable, framework-free chat widget for [Rasa](https://rasa.com) bots.

- **One script tag.** Drop it on any page; it renders inside a Shadow DOM so host CSS and the widget never touch each other.
- **Three ways to talk to Rasa.** REST, REST with token streaming (Rasa Pro ≥ 3.17) and Socket.IO.
- **Safe by default.** Every bot string is rendered as text or passed through DOMPurify; media URLs must be `http(s)`; videos run in a sandboxed iframe.
- **Accessible.** Keyboard operable, focus managed, live region for new messages, respects reduced motion.
- **Themeable.** CSS custom properties, light/dark/auto, left or right.
- **Rich messages.** Markdown (GFM), images, buttons, quick replies, cards carousel, dropdown, collapsible, PDF attachment, video, charts, location request.
- **TypeScript, tested, CI.** Vitest unit tests, Playwright end-to-end tests against a mock Rasa server, GitHub Actions.

## Install

### Script tag

```html
<script
  src="https://your-cdn.example.com/chatbot-widget/2.0.0/chatbot-widget.iife.js"
  data-server-url="https://bot.example.com/webhooks/rest/webhook"
  data-bot-name="Ava"
  data-primary-color="#0a7d4a"
  async
></script>
```

Any config key can be passed as a `data-*` attribute (kebab-case; nested keys use a dot, e.g. `data-greeting.text="Hi"`). Add `data-auto-init="false"` to mount manually with `ChatbotWidget.init(...)`.

### Loader (versioned CDN, zero inline script)

```html
<script
  src="https://your-cdn.example.com/chatbot-widget/2.0.0/loader.js"
  data-widget-key="acme-www"
  data-config-url="https://chat-gateway.example.com/config/{key}"
  async
></script>
```

`loader.js` (≈ 0.5 kB gzip) creates the `<chatbot-widget>` element with every `data-*` attribute
and loads `chatbot-widget.es.js` from the same directory (or `data-src`). Pin the version in
the path and give the module files a long cache lifetime. It needs no inline JavaScript, so it
works under a strict CSP; with Trusted Types enforced, allow the `chatbot-widget-loader` policy.
Optional: `data-integrity` for Subresource Integrity of the module, `data-base` to load the
module from another directory.

### npm

```bash
npm install @perfectwebtech/chatbot-widget
```

```ts
import { init } from "@perfectwebtech/chatbot-widget";

const widget = init({
  serverUrl: "https://bot.example.com/webhooks/rest/webhook",
  botName: "Ava",
  metadata: () => ({ page: location.pathname }),
  onEvent: (event) => analytics.track(`chat_${event.type}`, event),
});

widget.openChat();
```

The ES build code-splits: Chart.js and Socket.IO are loaded only when a chart or the socket transport is used.

### Declarative

```html
<chatbot-widget data-server-url="https://bot.example.com/webhooks/rest/webhook"></chatbot-widget>
<script type="module" src="chatbot-widget.es.js"></script>
```

## Configuration

| Key                                                    | Default                                       | Notes                                                                                                                                                                      |
| ------------------------------------------------------ | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serverUrl`                                            | `http://localhost:5005/webhooks/rest/webhook` | REST webhook URL, or the server origin for Socket.IO                                                                                                                       |
| `transport`                                            | `"rest"`                                      | `"rest"` or `"socketio"`                                                                                                                                                   |
| `streaming`                                            | `false`                                       | REST only. Sends `?stream=true`; Rasa Pro streams tokens as newline-delimited JSON. Leave off for Rasa OSS                                                                 |
| `socketPath`                                           | `/socket.io`                                  | `socketio_path` from `credentials.yml`                                                                                                                                     |
| `socketMetadataKey`                                    | `metadata`                                    | `metadata_key` from `credentials.yml` (`customData` for rasa-webchat bots)                                                                                                 |
| `socketUserEvent` / `socketBotEvent`                   | `user_uttered` / `bot_uttered`                | `user_message_evt` / `bot_message_evt`                                                                                                                                     |
| `authToken`                                            | –                                             | Sent as `?token=`. Rasa does **not** check it on the REST webhook; enforce it at your proxy                                                                                |
| `jwt`                                                  | –                                             | String or (async) function. Sent as `Authorization: Bearer` on REST and as `auth.token` on Socket.IO (checked by Rasa when `jwt_key` is set)                               |
| `metadata`                                             | –                                             | Object or function; sent with every message as REST `metadata` / Socket.IO `metadata`                                                                                      |
| `senderId`                                             | generated                                     | Conversation id                                                                                                                                                            |
| `tokenUrl`                                             | –                                             | Gateway token endpoint (see Security). The widget fetches, stores and refreshes the session token and uses the sender id it carries                                        |
| `configUrl` / `widgetKey`                              | –                                             | Fetch remote configuration once on start; `{key}` in the URL is replaced with `widgetKey`. Local attributes and `init()` options still win                                 |
| `storageConsent`                                       | `true`                                        | Set `false` until the visitor accepts storage: nothing is written to the browser; `grantConsent()` later persists the running conversation                                 |
| `persistSession`                                       | `true`                                        | Keep the sender id in `localStorage` across page loads                                                                                                                     |
| `persistHistory`                                       | `true`                                        | Keep the transcript across reloads and mirror it live into other open tabs (BroadcastChannel). Needs `persistSession`                                                      |
| `historyLimit` / `historyTtlMs`                        | `50` / 24 h                                   | Transcript size and age limits                                                                                                                                             |
| `storageKey`                                           | `chatbot-widget`                              | Prefix for storage keys                                                                                                                                                    |
| `requestTimeoutMs`                                     | `30000`                                       | REST request timeout; also the Socket.IO handshake timeout                                                                                                                 |
| `initialPayload`                                       | –                                             | Sent silently the first time the chat opens, e.g. `/greet`                                                                                                                 |
| `botName`, `launcherAvatar`, `botAvatar`, `userAvatar` |                                               | Branding; avatars fall back to icons                                                                                                                                       |
| `greeting`                                             | enabled                                       | `{ enabled, title, text, durationMs }`                                                                                                                                     |
| `openOnLoad`                                           | `false`                                       |                                                                                                                                                                            |
| `position`                                             | `"right"`                                     | `"right"` or `"left"`                                                                                                                                                      |
| `theme`                                                | `"auto"`                                      | `"auto"` follows `prefers-color-scheme`; or `"light"` / `"dark"`                                                                                                           |
| `primaryColor`                                         | –                                             | Shortcut for `--cw-primary`                                                                                                                                                |
| `locale`                                               | `<html lang>` → browser                       | BCP 47 tag. Picks the string pack (`en` built in; `es`, `de`, `fr`, `pt`, `hi`, `ar` as lazy chunks), text direction and time format                                       |
| `dir`                                                  | `"auto"`                                      | `"ltr"` / `"rtl"`; `auto` follows `locale`                                                                                                                                 |
| `showTimestamps`                                       | `false`                                       | `<time>` under every message, formatted for `locale`                                                                                                                       |
| `unreadBadge`                                          | `true`                                        | Count replies that arrive while closed on the launcher                                                                                                                     |
| `feedback`                                             | disabled                                      | `{ enabled, send, intent }`: thumbs up/down under bot text; `send` posts `/{intent}{"vote":"up"}` silently                                                                 |
| `triggers`                                             | `[]`                                          | Proactive rules, see Triggers                                                                                                                                              |
| `idleTimeoutMs` / `idleAction`                         | `0` / `notice`                                | End the conversation after inactivity: show a notice, `restart` (tells Rasa) or `clear`. Emits `idle`                                                                      |
| `voiceInput` / `voiceAutoSend`                         | `false`                                       | Microphone button that dictates into the composer (Web Speech API; hidden where unsupported). Auto-send sends when dictation ends                                          |
| `upload`                                               | disabled                                      | `{ url, maxBytes, accept, payload }`: attach button that posts the file to `url` (multipart `file` + `sender`, bearer token when available) and sends `payload` to the bot |
| `messages`                                             | from `locale`                                 | Override any UI string                                                                                                                                                     |
| `debug`                                                | `false`                                       | Console diagnostics                                                                                                                                                        |
| `onEvent`                                              | –                                             | `(event) => void`; see Events                                                                                                                                              |

## Theming

Set custom properties on the element (they inherit through the shadow boundary):

```css
chatbot-widget {
  --cw-primary: #0a7d4a;
  --cw-primary-contrast: #fff;
  --cw-font: "Inter", system-ui, sans-serif;
  --cw-radius: 12px;
  --cw-width: 400px;
  --cw-height: 600px;
  --cw-offset-x: 24px;
  --cw-offset-y: 24px;
  --cw-z-index: 9999;
}
```

Full list in [`src/styles.css`](src/styles.css). Below 480 px the panel goes full screen.

## API

```ts
const widget = init(config);
widget.openChat();
widget.closeChat();
widget.toggle();
await widget.send("hello"); // show "hello" and send it
await widget.send("/greet", ""); // send silently
await widget.restart(); // clear and send /restart
widget.clear(); // clear screen only
widget.receive([{ text: "Proactive message" }]); // render bot messages from your own code
widget.setHandoff({ status: "active", agent: { name: "Maria", avatar: "https://…" } });
widget.setHandoff({ status: "ended", agent: { name: "Maria" } }); // back to the bot
widget.config = { ...widget.config, theme: "dark" }; // reconfigure live
widget.grantConsent(); // allow storage from now on (storageConsent: true)
widget.exportTranscript(); // JSON string; exportTranscript("text") for plain text
widget.forget(); // erase everything stored in the browser and start a new conversation
widget.sendFile(file); // upload a File (requires upload.url) and tell the bot
widget.senderId;
widget.open;
widget.unreadCount;
widget.handoff; // current HandoffState or null
widget.history; // transcript entries (in memory even when persistence is off)
```

Custom string packs: `registerLocale("nl", { send: "Verzenden", … })` (missing keys fall back
to English); `loadLocale("de")` preloads a built-in pack.

## Remote configuration and multi-tenancy

With `configUrl` (and optionally `widgetKey`) the widget fetches a JSON object once on start
and merges it between the defaults and the local attributes, so one script tag can serve many
sites while the gateway decides bot name, colours, locale, triggers and endpoints per tenant.
Only plain-data keys are accepted (no callbacks, no nested `configUrl`); a `config-loaded`
event fires when it is applied, an `error` event with `context: "config"` when it fails (the
widget then runs with the local configuration).

[`examples/gateway`](examples/gateway/) serves `GET /config/{key}` from a tenants file and fills
in `serverUrl` and `tokenUrl` for you.

## Consent and data rights

- **Before consent**: `storageConsent: false` keeps the conversation id, transcript, session
  token and trigger markers in memory only. Call `grantConsent()` (or set `storageConsent: true`)
  once your consent banner is accepted; the running conversation is persisted at that point.
- **Export**: `exportTranscript()` returns the transcript (JSON or text) for a "download my
  data" button.
- **Erase**: `forget()` removes everything the widget stored in the browser, emits `forget`
  and starts a fresh conversation. Rasa keeps conversations in its tracker store; delete them
  there (for example with a scheduled job on the store's database) as part of your retention
  policy, since Rasa's HTTP API has no delete endpoint for trackers.

## Conversation persistence

With `persistHistory` (default on) the transcript is stored in `localStorage` under
`<storageKey>:history`, scoped to the sender id and dropped after `historyTtlMs`. Reloading
re-renders it (without re-sending `initialPayload` or re-prompting for location), and every open
tab mirrors new messages, clears and handoff changes live through a `BroadcastChannel`. Turn it
off for shared kiosks or when the transcript contains data that must not stay in the browser.

## File uploads, voice and idle sessions

- **Uploads**: set `upload.url` to a multipart endpoint that returns `{ "url": "https://…", "name": "…" }`
  (the gateway example provides one when `UPLOAD_DIR` is set and advertises it through remote
  config). The file is shown as a chip in the transcript and the bot receives
  `/upload{"url":…,"name":…,"type":…,"size":…}` by default, so a Rasa intent or action can fetch
  the file from the URL. `maxBytes` and `accept` are checked client-side first; `sendFile(file)` is
  the programmatic entry point for drag-and-drop or paste.
- **Voice**: `voiceInput: true` shows a microphone button in browsers that implement the Web
  Speech API (Chrome, Edge, Safari). The transcript is dictated into the composer in the widget's
  locale; `voiceAutoSend` sends it as soon as recognition ends. Emits `voice` events.
- **Idle sessions**: Rasa only expires a session on the next message (`session_expiration_time`);
  `idleTimeoutMs` adds the visible counterpart. After the timeout the widget shows a notice and,
  with `idleAction: "restart"`, sends `/restart` so the next message starts a fresh session, or
  clears the transcript with `"clear"`.

## Human handoff

Send this from a custom action (or `pattern_human_handoff` in Rasa Pro) when an agent takes over:

```json
{
  "custom": {
    "payload": "handoff",
    "data": { "status": "active", "agent": { "name": "Maria", "avatar": "https://…" } }
  }
}
```

`status` is `requested`, `active` or `ended`. The header shows the agent, bot rows use the agent's
avatar, a status line is announced, the element gets a `handoff="active"` attribute for your own
CSS, and a `handoff` event fires. The state survives reloads with the transcript. Routing the
conversation to an agent desk (Chatwoot, Zendesk, Salesforce) happens on the server: the widget
keeps talking to the same Rasa endpoint, so your action server or a proxy forwards messages while
`active` and sends `ended` when the agent closes the ticket.

## Triggers

```js
init({
  serverUrl: "…",
  triggers: [
    { on: "delay", value: 15000, action: "greeting", text: "Questions about pricing?" },
    { on: "scroll", value: 70, action: "message", text: "Want a demo? Just ask." },
    { on: "exit", action: "payload", payload: "/offer_help" },
  ],
});
```

`on`: `delay` (ms), `scroll` (% of page), `exit` (pointer leaves through the top edge).
`action`: `open`, `greeting` (bubble only), `message` (bot message + bubble while closed) or
`payload` (sent silently). Each rule fires once per browser session unless `once: false`.

## Events

`onEvent` and DOM events (`chatbot-widget:<type>`, bubbling and composed) fire for
`ready`, `open`, `close`, `message-sent`, `message-received`, `restart`, `clear`, `feedback`,
`handoff`, `trigger`, `history-restored`, `unread`, `config-loaded`, `session`, `forget`, `idle`,
`voice`, `upload`, `error`.

Forward them to your analytics with one listener, e.g. for GA4 / Google Tag Manager:

```js
document.addEventListener("chatbot-widget:message-sent", (e) =>
  window.dataLayer?.push({ event: "chat_message_sent", chat_text_length: e.detail.text.length }),
);
document.addEventListener("chatbot-widget:feedback", (e) =>
  window.dataLayer?.push({ event: "chat_feedback", chat_vote: e.detail.vote }),
);
```

```js
document.addEventListener("chatbot-widget:message-sent", (e) => console.log(e.detail));
```

## Rasa response formats

Standard `text`, `image`, `buttons`, `attachment{type:"video"}` plus `custom` payloads:

| `custom.payload` | `custom.data`                                                                |
| ---------------- | ---------------------------------------------------------------------------- |
| `quickReplies`   | `[{ title, payload }]`                                                       |
| `cardsCarousel`  | `[{ title, subtitle?, image?, payload? \| url? }]`                           |
| `dropDown`       | `[{ label, value }]`                                                         |
| `collapsible`    | `[{ title, description }]` (description is Markdown)                         |
| `chart`          | `{ title, labels, backgroundColor, chartsData, chartType, displayLegend }`   |
| `pdf_attachment` | `custom.url`, `custom.title`                                                 |
| `location`       | asks the browser for coordinates and sends `/inform{"latitude","longitude"}` |
| `handoff`        | `{ status: "requested" \| "active" \| "ended", agent?: { name, avatar } }`   |

Socket.IO payloads (`quick_replies`, `attachment{type:"image"}`, bare custom objects) are normalised to the same shapes.

## Security

- Every bot string goes through Markdown → DOMPurify (no `style`, `iframe`, forms, SVG, event
  handlers); URLs must be `http(s)`; links open with `rel="noopener noreferrer"`; videos load
  in a sandboxed iframe. The e2e suite fires XSS payloads through every message channel.
- **Rasa does not authenticate the REST webhook.** Use [`examples/gateway`](examples/gateway/)
  (a dependency-free Node proxy) or your API gateway to issue short-lived tokens bound to the
  sender id and page origin, pin `sender` server-side, rate-limit and restrict CORS. Point the
  widget at it with `tokenUrl`; it fetches the token before the first message, refreshes it
  before expiry and sends it as `Authorization: Bearer`, with zero code on the page.
- **Content Security Policy.** The widget needs no `'unsafe-inline'`: styles are adopted via
  `CSSStyleSheet.replaceSync()` and colours are set through the CSSOM, icons are inline SVG
  without `style` attributes. A strict policy that works:

  ```
  default-src 'self';
  script-src 'self' https://cdn.example.com;
  connect-src 'self' https://bot.example.com;
  img-src 'self' https: data:;
  frame-src https://www.youtube.com;
  style-src 'self';
  require-trusted-types-for 'script'; trusted-types dompurify chatbot-widget-loader;
  ```

  Under Trusted Types enforcement DOMPurify returns `TrustedHTML` from its `dompurify` policy,
  so that policy name must be allowed. Chart.js draws on a `<canvas>` and needs nothing extra.
  Bot images and video embeds need their hosts in `img-src` / `frame-src`.

- Transcript persistence stores conversation text in `localStorage`; disable `persistHistory`
  where that conflicts with your data-retention or consent rules.

## Accessibility

Targets WCAG 2.2 AA: the launcher, panel and modal are keyboard operable (`Enter`, `Escape`,
`Tab`), every control has an accessible name, the log is an `aria-live="polite"` region,
focus is visible, every interactive target is at least 24 × 24 px, text meets the 4.5:1
contrast ratio in both themes, and `prefers-reduced-motion` disables animations. The e2e
suite runs axe-core (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`, `best-practice`)
against the widget closed, open with every rich message type, and with the chart modal, and
fails on any violation.

## Rasa setup

```yaml
# credentials.yml
rest:
socketio:
  user_message_evt: user_uttered
  bot_message_evt: bot_uttered
  session_persistence: true
  # jwt_key: <secret>   # then pass `jwt` in the widget config
```

```bash
rasa run --enable-api --cors "https://www.example.com"
```

Serve the widget and Rasa over HTTPS, restrict `--cors` to your origins, and put Rasa behind a reverse proxy that rate-limits and (if you need auth on REST) validates `token`/`Authorization`.

## Development

```bash
npm install
npm run dev          # demo page on http://localhost:5173 (start `node e2e/mock-rasa.mjs` too)
npm test             # unit tests (vitest + jsdom)
npm run test:gateway # auth gateway example (node:test)
npm run e2e          # Playwright against the mock server; set PLAYWRIGHT_CHROMIUM_PATH to reuse a local Chromium
npm run build        # dist/chatbot-widget.es.js (+chunks), dist/chatbot-widget.iife.js, dist/loader.js
npm run size         # gzip sizes against the budget in scripts/size-budget.mjs (CI fails when exceeded)
npm run check        # lint + typecheck + test + build + size + e2e
```

Bundle sizes (gzip): loader ≈ 0.5 kB, core ES ≈ 55 kB, locale chunks ≈ 0.6 kB each (lazy), Chart.js chunk ≈ 82 kB (lazy), Socket.IO chunk ≈ 19 kB (lazy), all-in-one IIFE ≈ 137 kB. See [CHANGELOG.md](CHANGELOG.md) for release notes.
