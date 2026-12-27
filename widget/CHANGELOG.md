# Changelog

All notable changes to `@perfectwebtech/chatbot-widget` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [2.0.0-beta.1] - 2026-12-27

First feature-complete pre-release of the rebuilt widget.

### Added

- **Core**: `<chatbot-widget>` custom element with Shadow DOM, `data-*` auto-init, `init()` API,
  REST (with NDJSON streaming) and Socket.IO transports, retries with backoff and an offline queue.
- **Rendering**: Markdown (sanitised with DOMPurify), buttons and quick replies, images, cards and
  carousels, Chart.js charts (lazy), collapsibles, dropdowns, location requests, typing indicator,
  streaming bubbles.
- **Conversation**: persisted sender id and transcript (TTL, cross-tab sync), unread badge,
  timestamps, retry chip, restart/clear, greeting, proactive triggers (delay, scroll, exit intent).
- **Human handoff**: `custom` payload protocol with header/avatar switch and system notices;
  thumbs up/down feedback.
- **Internationalisation**: English in the core bundle, `es`, `de`, `fr`, `pt`, `hi`, `ar` as
  lazy chunks, custom packs via `registerLocale()`, RTL layout.
- **Platform**: versioned CDN `loader.js`, remote configuration (`configUrl`/`widgetKey`),
  gateway sessions (`tokenUrl`), consent gate (`storageConsent`, `grantConsent()`),
  `exportTranscript()`, `forget()`.
- **Composer**: file uploads (`upload.url`), voice dictation (`voiceInput`, Web Speech API),
  idle-session expiry (`idleTimeoutMs`, `idleAction`).
- **Security**: strict-CSP compatible (no inline script/style), Trusted Types support,
  `authToken`/`jwt`, safe URL filtering, `examples/gateway` (token issuing, origin binding,
  sender pinning, rate limiting, multi-tenancy, uploads) with its own test-suite.
- **Accessibility**: WCAG 2.2 AA checked with axe-core in e2e; focus trap, live regions,
  reduced-motion support.
- **Quality**: Vitest unit tests, Playwright e2e against a mock Rasa and the real gateway,
  bundle-size budget, GitHub Actions CI.

### Changed

- Complete rewrite in TypeScript. The 1.x jQuery widget (`static/`) is kept in the repository for
  reference only and receives no new features.

[2.0.0-beta.1]: https://github.com/perfectwebtech/Chatbot-Widget/releases/tag/v2.0.0-beta.1
