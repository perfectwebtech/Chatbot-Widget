import {
  configFromDataset,
  resolveConfig,
  resolveDir,
  type PartialWidgetConfig,
  type TriggerConfig,
  type WidgetConfig,
} from "./config";
import { h, icon, ICONS, uuid } from "./dom";
import { HistoryStore, type HistoryBroadcast, type HistoryEntry } from "./history";
import { format } from "./locales";
import {
  botRow,
  botTextBubble,
  feedbackBar,
  renderMessage,
  systemRow,
  timeNode,
  TRANSIENT_CLASS,
  userRow,
  type RenderContext,
} from "./renderers";
import { isSafeUrl, markdownToSafeHtml } from "./sanitize";
import styles from "./styles.css?inline";
import { createTransport, type Transport } from "./transport";
import { TriggerManager } from "./triggers";
import type { FeedbackVote, HandoffState, RasaMessage, WidgetEvent } from "./types";

let sharedSheet: CSSStyleSheet | null = null;

function adoptStyles(root: ShadowRoot): void {
  if ("adoptedStyleSheets" in Document.prototype && typeof CSSStyleSheet !== "undefined") {
    try {
      if (!sharedSheet) {
        sharedSheet = new CSSStyleSheet();
        sharedSheet.replaceSync(styles);
      }
      root.adoptedStyleSheets = [sharedSheet];
      return;
    } catch {
      // fall through to a <style> element
    }
  }
  root.appendChild(h("style", { text: styles }));
}

/**
 * `<chatbot-widget>` custom element.
 *
 * Usage: `ChatbotWidget.init({ serverUrl: "…" })` or
 * `<chatbot-widget data-server-url="…"></chatbot-widget>`.
 */
export class ChatbotWidgetElement extends HTMLElement {
  static readonly tagName = "chatbot-widget";

  #config: WidgetConfig = resolveConfig();
  #pending: PartialWidgetConfig | null = null;
  #transport: Transport | null = null;
  #senderId = "";
  #root: ShadowRoot;
  #rendered = false;
  #open = false;
  #initialSent = false;
  #busy = false;
  #queue: string[] = [];
  #restarting = false;
  #streamBubble: HTMLElement | null = null;
  #streamText = "";
  #lastStreamedText: string | null = null;
  #greetingTimer: ReturnType<typeof setTimeout> | null = null;
  #unsubscribe: Array<() => void> = [];
  #history: HistoryStore | null = null;
  #historyKey = "";
  #triggers: TriggerManager | null = null;
  #handoff: HandoffState | null = null;
  #unread = 0;

  // shell references
  #launcher!: HTMLButtonElement;
  #badge!: HTMLElement;
  #panel!: HTMLElement;
  #log!: HTMLElement;
  #input!: HTMLTextAreaElement;
  #sendBtn!: HTMLButtonElement;
  #typing!: HTMLElement;
  #greeting!: HTMLElement;
  #banner!: HTMLElement;
  #modal!: HTMLElement;
  #modalBody!: HTMLElement;
  #title!: HTMLElement;
  #subtitle!: HTMLElement;
  #headerAvatar!: HTMLElement;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: "open" });
    adoptStyles(this.#root);
  }

  /** Current (fully resolved) configuration. */
  get config(): WidgetConfig {
    return this.#config;
  }

  /** Replace the configuration. Safe to call before or after the element is connected. */
  set config(value: PartialWidgetConfig) {
    this.#pending = value;
    if (this.isConnected) this.#applyConfig();
  }

  get open(): boolean {
    return this.#open;
  }

  get senderId(): string {
    return this.#senderId;
  }

  /** Bot replies that arrived while the chat was closed. */
  get unreadCount(): number {
    return this.#unread;
  }

  /** Current human-handoff state, or `null` while talking to the bot. */
  get handoff(): HandoffState | null {
    return this.#handoff;
  }

  /** The stored transcript (empty unless `persistHistory` is on). */
  get history(): readonly HistoryEntry[] {
    return this.#history?.entries ?? [];
  }

  connectedCallback(): void {
    if (!this.#rendered) {
      this.#renderShell();
      this.#rendered = true;
    }
    this.#applyConfig();
  }

  disconnectedCallback(): void {
    this.#teardownTransport();
    this.#triggers?.stop();
    this.#history?.dispose();
    this.#history = null;
    this.#historyKey = "";
    if (this.#greetingTimer) clearTimeout(this.#greetingTimer);
  }

  /* ------------------------------------------------------------------ */
  /* public API                                                          */
  /* ------------------------------------------------------------------ */

  openChat(): void {
    if (this.#open) return;
    this.#open = true;
    this.setAttribute("open", "");
    this.#panel.hidden = false;
    this.#greeting.hidden = true;
    this.#launcher.setAttribute("aria-expanded", "true");
    this.#setUnread(0);
    this.#input.focus();
    this.#scrollToBottom();
    this.#emit({ type: "open" });
    if (!this.#initialSent && this.#config.initialPayload) {
      this.#initialSent = true;
      void this.send(this.#config.initialPayload, "");
    }
  }

  closeChat(): void {
    if (!this.#open) return;
    this.#open = false;
    this.removeAttribute("open");
    this.#panel.hidden = true;
    this.#launcher.setAttribute("aria-expanded", "false");
    this.#launcher.focus();
    this.#emit({ type: "close" });
  }

  toggle(): void {
    if (this.#open) this.closeChat();
    else this.openChat();
  }

  /**
   * Send a message to the bot. `displayText` is what the user bubble shows
   * (defaults to `payload`; pass `""` to send silently, e.g. for intents).
   * Messages sent while a reply is pending are queued and delivered in order.
   */
  async send(payload: string, displayText: string = payload): Promise<void> {
    const text = payload.trim();
    if (!text) return;
    this.#clearTransient();
    if (displayText) {
      const ts = Date.now();
      this.#append(this.#stamp(userRow(displayText, this.#config), ts));
      this.#record({ id: uuid(), role: "user", ts, text: displayText });
    }
    this.#emit({ type: "message-sent", text: displayText, payload: text });
    this.#queue.push(text);
    if (!this.#busy) await this.#drain();
  }

  async #drain(): Promise<void> {
    this.#setBusy(true);
    try {
      while (this.#queue.length) {
        const text = this.#queue.shift()!;
        this.#showTyping();
        try {
          await this.#ensureTransport().send(text);
        } catch (error) {
          this.#hideTyping();
          this.#appendFallback(text);
          this.#emit({ type: "error", error, context: "send" });
        }
      }
    } finally {
      this.#setBusy(false);
    }
  }

  /** Clear the screen and send `/restart` to Rasa. */
  async restart(): Promise<void> {
    this.#queue.length = 0;
    this.clear();
    this.#emit({ type: "restart" });
    this.#initialSent = false;
    this.#restarting = true;
    this.#showTyping();
    this.#setBusy(true);
    try {
      await this.#ensureTransport().send("/restart");
    } catch (error) {
      this.#emit({ type: "error", error, context: "restart" });
    } finally {
      this.#restarting = false;
      this.#hideTyping();
      this.#setBusy(false);
      if (this.#config.initialPayload) {
        this.#initialSent = true;
        void this.send(this.#config.initialPayload, "");
      }
    }
  }

  /** Remove every message from the screen (and the stored transcript) without telling the bot. */
  clear(): void {
    this.#resetLog();
    this.#history?.clear();
    this.#applyHandoff(null, { announce: false, persist: false });
    this.#emit({ type: "clear" });
  }

  /** Render bot messages produced elsewhere (e.g. a proactive campaign). */
  receive(messages: RasaMessage[]): void {
    this.#handleMessages(messages);
  }

  /** Switch the header and avatars to a human agent (or back to the bot with `null`). */
  setHandoff(state: HandoffState | null): void {
    this.#applyHandoff(state, { announce: true, persist: true });
  }

  /* ------------------------------------------------------------------ */
  /* internals                                                           */
  /* ------------------------------------------------------------------ */

  #applyConfig(): void {
    const fromAttributes = configFromDataset(this.dataset);
    this.#config = resolveConfig({ ...fromAttributes, ...(this.#pending ?? {}) });
    const config = this.#config;

    this.#senderId = config.senderId ?? this.#loadSenderId();
    this.#teardownTransport();

    this.setAttribute("position", config.position);
    if (config.theme === "auto") this.removeAttribute("theme");
    else this.setAttribute("theme", config.theme);
    if (config.primaryColor) this.style.setProperty("--cw-primary", config.primaryColor);
    const dir = resolveDir(config);
    this.setAttribute("dir", dir);
    for (const node of [this.#launcher, this.#panel, this.#greeting]) {
      node.setAttribute("dir", dir);
      if (config.locale) node.setAttribute("lang", config.locale);
    }

    const { messages } = config;
    this.#title.textContent = config.botName;
    this.#launcher.replaceChildren(
      isSafeUrl(config.launcherAvatar)
        ? h("img", { src: config.launcherAvatar, alt: "" })
        : icon(ICONS.chat),
      this.#badge,
    );
    this.#setUnread(this.#unread);
    this.#headerAvatar.replaceChildren(
      isSafeUrl(config.botAvatar)
        ? h("img", { src: config.botAvatar, alt: "", class: "cw-header__avatar" })
        : icon(ICONS.bot),
    );
    this.#input.placeholder = messages.inputPlaceholder;
    this.#input.setAttribute("aria-label", messages.inputPlaceholder);
    this.#sendBtn.setAttribute("aria-label", messages.send);
    this.#typing.setAttribute("aria-label", messages.typing);
    this.#banner.textContent = messages.offline;
    this.#root.querySelector(".cw-action--restart")?.setAttribute("aria-label", messages.restart);
    this.#root.querySelector(".cw-action--clear")?.setAttribute("aria-label", messages.clear);
    this.#root.querySelector(".cw-action--close")?.setAttribute("aria-label", messages.close);
    this.#root.querySelector(".cw-modal__close")?.setAttribute("aria-label", messages.close);
    this.#root.querySelector(".cw-greeting__close")?.setAttribute("aria-label", messages.dismiss);

    this.#greeting.querySelector(".cw-greeting__title")!.textContent = config.greeting.title;
    this.#greeting.querySelector(".cw-greeting__text")!.textContent = config.greeting.text;
    if (this.#greetingTimer) clearTimeout(this.#greetingTimer);
    const showGreeting = config.greeting.enabled && !config.openOnLoad && !this.#open;
    this.#greeting.hidden = !showGreeting;
    if (showGreeting) this.#scheduleGreetingHide();

    this.#setupHistory();
    this.#applyHandoff(this.#handoff, { announce: false, persist: false });

    this.#triggers?.stop();
    this.#triggers = new TriggerManager(config.storageKey);
    if (config.triggers.length) {
      this.#triggers.start(config.triggers, {
        fire: (trigger, index) => this.#fireTrigger(trigger, index),
      });
    }

    this.#emit({ type: "ready" });
    if (config.openOnLoad) this.openChat();
  }

  #loadSenderId(): string {
    const { persistSession, storageKey } = this.#config;
    const key = `${storageKey}:sender`;
    if (persistSession) {
      try {
        const existing = localStorage.getItem(key);
        if (existing) return existing;
      } catch {
        // storage unavailable (private mode, blocked) — fall back to in-memory id
      }
    }
    const id = uuid();
    if (persistSession) {
      try {
        localStorage.setItem(key, id);
      } catch {
        // ignore
      }
    }
    return id;
  }

  /* ---------- transcript persistence & cross-tab sync ---------- */

  #setupHistory(): void {
    const config = this.#config;
    const key = config.persistHistory
      ? `${config.storageKey}|${this.#senderId}|${config.historyLimit}|${config.historyTtlMs}`
      : "";
    if (key === this.#historyKey) return;
    this.#historyKey = key;
    this.#history?.dispose();
    this.#history = null;
    if (!key) return;
    this.#history = new HistoryStore({
      key: config.storageKey,
      senderId: this.#senderId,
      limit: config.historyLimit,
      ttlMs: config.historyTtlMs,
      persist: true,
      onRemote: (event) => this.#onRemote(event),
    });
    this.#restoreHistory();
  }

  #restoreHistory(): void {
    if (!this.#history) return;
    const entries = this.#history.load();
    this.#resetLog();
    for (const entry of entries) this.#renderEntry(entry, true);
    const handoff = this.#history.handoff;
    this.#handoff = null;
    if (handoff) this.#applyHandoff(handoff, { announce: false, persist: false });
    if (entries.length) {
      this.#initialSent = true;
      this.#emit({ type: "history-restored", count: entries.length });
    }
    this.#scrollToBottom();
  }

  #renderEntry(entry: HistoryEntry, replay: boolean): void {
    if (entry.role === "user") {
      if (entry.text) this.#append(this.#stamp(userRow(entry.text, this.#config), entry.ts));
      return;
    }
    const message = entry.message ?? (entry.text !== undefined ? { text: entry.text } : null);
    if (message) this.#renderBotMessage(message, entry.ts, replay);
  }

  #onRemote(event: HistoryBroadcast): void {
    if (event.type === "append") {
      this.#renderEntry(event.entry, true);
      if (event.entry.role === "bot") this.#bumpUnread(1);
    } else if (event.type === "clear") {
      this.#resetLog();
      this.#applyHandoff(null, { announce: false, persist: false });
      this.#emit({ type: "clear" });
    } else if (event.type === "handoff") {
      this.#applyHandoff(event.state, { announce: true, persist: false });
    }
  }

  #record(entry: HistoryEntry): void {
    this.#history?.append(entry);
  }

  /* ---------- transport ---------- */

  #ensureTransport(): Transport {
    if (this.#transport) return this.#transport;
    const transport = createTransport(this.#config, this.#senderId);
    this.#unsubscribe = [
      transport.on("message", (messages) => this.#handleMessages(messages)),
      transport.on("chunk", ({ text }) => this.#handleChunk(text)),
      transport.on("streamEnd", () => this.#finishStream()),
      transport.on("connected", () => {
        this.#banner.hidden = true;
      }),
      transport.on("disconnected", () => {
        if (transport.kind === "socketio") this.#banner.hidden = false;
      }),
      transport.on("error", ({ error, context }) => {
        this.#log_(`transport error (${context})`, error);
        this.#emit({ type: "error", error, context });
      }),
    ];
    this.#transport = transport;
    void transport.connect().catch((error) => {
      this.#emit({ type: "error", error, context: "connect" });
    });
    return transport;
  }

  #teardownTransport(): void {
    this.#unsubscribe.forEach((off) => off());
    this.#unsubscribe = [];
    this.#transport?.disconnect();
    this.#transport?.removeAll();
    this.#transport = null;
  }

  /* ---------- rendering ---------- */

  #renderContext(replay = false): RenderContext {
    const agentAvatar =
      this.#handoff?.status === "active" ? this.#handoff.agent?.avatar : undefined;
    const config = agentAvatar ? { ...this.#config, botAvatar: agentAvatar } : this.#config;
    return {
      config,
      replay,
      send: (payload, displayText) => void this.send(payload, displayText ?? payload),
      openModal: (content, label) => this.#openModal(content, label),
      setInputDisabled: (disabled) => this.#setInputDisabled(disabled),
      handoff: (state) => this.#applyHandoff(state, { announce: true, persist: true }),
      log: (...args) => this.#log_(...args),
    };
  }

  #handleMessages(incoming: RasaMessage[]): void {
    this.#hideTyping();
    if (this.#streamBubble) {
      // the final message supersedes the streamed draft
      this.#streamBubble.closest(".cw-row")?.remove();
      this.#streamBubble = null;
      this.#streamText = "";
      this.#lastStreamedText = null;
    }
    // Rasa Pro 3.18–3.20 send the assembled text again after stream_end; drop that echo.
    const messages = incoming.filter((message) => {
      if (this.#lastStreamedText === null) return true;
      const onlyText =
        typeof message.text === "string" &&
        !message.image &&
        !message.buttons &&
        !message.attachment &&
        !message.custom;
      if (onlyText && message.text!.trim() === this.#lastStreamedText.trim()) {
        this.#lastStreamedText = null;
        return false;
      }
      return true;
    });
    if (messages.length) this.#lastStreamedText = null;
    if (!messages.length) {
      // an empty reply is normal after /restart and after a de-duplicated stream echo
      if (incoming.length || this.#restarting) return;
      this.#appendFallback();
      return;
    }
    const ts = Date.now();
    let visible = 0;
    for (const message of messages) {
      if (this.#renderBotMessage(message, ts, false)) visible += 1;
      this.#record({ id: uuid(), role: "bot", ts, message });
    }
    this.#emit({ type: "message-received", messages });
    this.#bumpUnread(visible);
    if (this.#open) this.#input.focus();
  }

  /** Render one bot message; returns whether anything visible was added. */
  #renderBotMessage(message: RasaMessage, ts: number, replay: boolean): boolean {
    const rows = renderMessage(message, this.#renderContext(replay));
    if (!rows.length) return false;
    const hasText = typeof message.text === "string" && message.text.trim() !== "";
    if (hasText && this.#config.feedback.enabled) {
      rows[0]!
        .querySelector(".cw-row__content")
        ?.appendChild(
          feedbackBar(this.#config.messages, (vote) => this.#onFeedback(vote, message)),
        );
    }
    this.#stamp(rows[rows.length - 1]!, ts);
    for (const row of rows) this.#append(row);
    return true;
  }

  #handleChunk(text: string): void {
    this.#hideTyping();
    if (!this.#streamBubble) {
      const bubble = h("div", { class: "cw-bubble cw-bubble--bot cw-bubble--streaming" });
      this.#streamBubble = bubble;
      this.#streamText = "";
      this.#append(botRow(bubble, this.#renderContext().config));
    }
    this.#streamText += text;
    this.#streamBubble.textContent = this.#streamText;
    this.#scrollToBottom();
  }

  #finishStream(): void {
    if (!this.#streamBubble) return;
    const bubble = this.#streamBubble;
    const text = this.#streamText;
    bubble.classList.remove("cw-bubble--streaming");
    bubble.innerHTML = markdownToSafeHtml(text);
    const message: RasaMessage = { text };
    const ts = Date.now();
    const row = bubble.closest<HTMLElement>(".cw-row");
    if (row) {
      if (this.#config.feedback.enabled) {
        row
          .querySelector(".cw-row__content")
          ?.appendChild(
            feedbackBar(this.#config.messages, (vote) => this.#onFeedback(vote, message)),
          );
      }
      this.#stamp(row, ts);
    }
    this.#record({ id: uuid(), role: "bot", ts, text });
    this.#emit({ type: "message-received", messages: [message] });
    this.#bumpUnread(1);
    this.#lastStreamedText = text;
    this.#streamBubble = null;
    this.#streamText = "";
  }

  #onFeedback(vote: FeedbackVote, message: RasaMessage): void {
    const text = typeof message.text === "string" ? message.text : "";
    this.#emit({ type: "feedback", vote, text, message });
    const { feedback } = this.#config;
    if (feedback.send) {
      void this.send(`/${feedback.intent}${JSON.stringify({ vote })}`, "");
    }
  }

  #appendFallback(retryPayload?: string): void {
    const { messages } = this.#config;
    const parts: HTMLElement[] = [botTextBubble(messages.fallback)];
    if (retryPayload) {
      const retry = h("button", {
        class: "cw-chip cw-chip--retry",
        type: "button",
        text: messages.retry,
      });
      const group = h("div", { class: `cw-buttons cw-buttons--row ${TRANSIENT_CLASS}` }, retry);
      retry.addEventListener("click", () => {
        group.remove();
        void this.send(retryPayload, "");
      });
      parts.push(group);
    }
    this.#append(botRow(parts, this.#renderContext().config));
  }

  /* ---------- handoff ---------- */

  #applyHandoff(
    state: HandoffState | null,
    options: { announce: boolean; persist: boolean },
  ): void {
    const { messages } = this.#config;
    const agentName = state?.agent?.name || messages.liveAgent;
    this.#handoff = state && state.status !== "ended" ? state : null;

    const active = this.#handoff?.status === "active";
    this.#title.textContent = active ? agentName : this.#config.botName;
    this.#subtitle.textContent = active ? messages.liveAgent : "";
    this.#subtitle.hidden = !active;
    const avatar = active ? this.#handoff?.agent?.avatar : this.#config.botAvatar;
    this.#headerAvatar.replaceChildren(
      isSafeUrl(avatar)
        ? h("img", { src: avatar as string, alt: "", class: "cw-header__avatar" })
        : icon(active ? ICONS.headset : ICONS.bot),
    );
    if (this.#handoff) this.setAttribute("handoff", this.#handoff.status);
    else this.removeAttribute("handoff");

    if (state && options.announce) {
      const text =
        state.status === "requested"
          ? messages.handoffRequested
          : state.status === "active"
            ? format(messages.handoffActive, { agent: agentName })
            : format(messages.handoffEnded, { agent: agentName });
      this.#append(systemRow(text));
    }
    if (options.persist) this.#history?.setHandoff(this.#handoff);
    if (state) this.#emit({ type: "handoff", state });
  }

  /* ---------- proactive triggers ---------- */

  #fireTrigger(trigger: TriggerConfig, index: number): void {
    this.#emit({ type: "trigger", trigger, index });
    switch (trigger.action) {
      case "open":
        this.openChat();
        break;
      case "greeting":
        if (!this.#open) this.#showGreeting(trigger.text);
        break;
      case "message":
        if (trigger.text) {
          this.receive([{ text: trigger.text }]);
          if (!this.#open) this.#showGreeting(trigger.text);
        }
        break;
      case "payload":
        if (trigger.payload) void this.send(trigger.payload, "");
        break;
      default:
        break;
    }
  }

  #showGreeting(text?: string): void {
    if (text) this.#greeting.querySelector(".cw-greeting__text")!.textContent = text;
    this.#greeting.hidden = false;
    this.#scheduleGreetingHide();
  }

  #scheduleGreetingHide(): void {
    if (this.#greetingTimer) clearTimeout(this.#greetingTimer);
    const { durationMs } = this.#config.greeting;
    if (durationMs > 0) {
      this.#greetingTimer = setTimeout(() => {
        this.#greeting.hidden = true;
      }, durationMs);
    }
  }

  /* ---------- unread badge ---------- */

  #bumpUnread(count: number): void {
    if (this.#open || count <= 0 || !this.#config.unreadBadge) return;
    this.#setUnread(this.#unread + count);
  }

  #setUnread(count: number): void {
    const changed = count !== this.#unread;
    this.#unread = count;
    const { messages } = this.#config;
    const show = count > 0 && this.#config.unreadBadge;
    this.#badge.hidden = !show;
    this.#badge.textContent = count > 99 ? "99+" : String(count);
    this.#launcher.setAttribute(
      "aria-label",
      show ? `${messages.open} (${format(messages.unread, { count })})` : messages.open,
    );
    if (changed) this.#emit({ type: "unread", count });
  }

  /* ---------- log helpers ---------- */

  #stamp(row: HTMLElement, ts: number): HTMLElement {
    if (this.#config.showTimestamps) {
      row.querySelector(".cw-row__content")?.appendChild(timeNode(ts, this.#config.locale));
    }
    return row;
  }

  #append(row: HTMLElement): void {
    this.#log.insertBefore(row, this.#typing);
    this.#scrollToBottom();
  }

  #resetLog(): void {
    this.#log.replaceChildren(this.#typing);
    this.#hideTyping();
    this.#streamBubble = null;
    this.#streamText = "";
    this.#lastStreamedText = null;
  }

  #clearTransient(): void {
    this.#log.querySelectorAll(`.${TRANSIENT_CLASS}`).forEach((node) => node.remove());
  }

  #showTyping(): void {
    this.#typing.hidden = false;
    this.#scrollToBottom();
  }

  #hideTyping(): void {
    this.#typing.hidden = true;
  }

  /** While a reply is pending the user may keep typing; only sending is blocked. */
  #setBusy(busy: boolean): void {
    this.#busy = busy;
    this.#sendBtn.disabled = busy || this.#input.disabled;
  }

  /** Used by payloads such as `location` that must block input until they resolve. */
  #setInputDisabled(disabled: boolean): void {
    this.#input.disabled = disabled;
    this.#sendBtn.disabled = disabled || this.#busy;
    if (!disabled && this.#open) this.#input.focus();
  }

  #scrollToBottom(): void {
    this.#log.scrollTop = this.#log.scrollHeight;
  }

  #openModal(content: HTMLElement, label: string): void {
    this.#modalBody.replaceChildren(content);
    this.#modal.querySelector(".cw-modal__dialog")?.setAttribute("aria-label", label);
    this.#modal.hidden = false;
    (this.#modal.querySelector(".cw-modal__close") as HTMLElement | null)?.focus();
  }

  #closeModal(): void {
    this.#modal.hidden = true;
    this.#modalBody.replaceChildren();
    this.#input.focus();
  }

  #submit(): void {
    const text = this.#input.value;
    if (!text.trim()) return;
    this.#input.value = "";
    this.#autosize();
    void this.send(text.trim());
  }

  #autosize(): void {
    this.#input.style.height = "auto";
    this.#input.style.height = `${Math.min(this.#input.scrollHeight, 120)}px`;
  }

  #emit(event: WidgetEvent): void {
    try {
      this.#config.onEvent?.(event);
    } catch (error) {
      this.#log_("onEvent hook failed", error);
    }
    this.dispatchEvent(
      new CustomEvent(`chatbot-widget:${event.type}`, {
        detail: event,
        bubbles: true,
        composed: true,
      }),
    );
  }

  #log_(...args: unknown[]): void {
    if (this.#config.debug) console.warn("[chatbot-widget]", ...args);
  }

  #renderShell(): void {
    const actionButton = (name: string, pathData: string, handler: () => void) => {
      const button = h(
        "button",
        { class: `cw-iconbtn cw-action cw-action--${name}`, type: "button" },
        icon(pathData),
      );
      button.addEventListener("click", handler);
      return button;
    };

    this.#badge = h("span", { class: "cw-launcher__badge", "aria-hidden": "true", hidden: true });
    this.#launcher = h("button", {
      class: "cw-launcher",
      type: "button",
      "aria-expanded": "false",
    });
    this.#launcher.addEventListener("click", () => this.toggle());

    this.#greeting = h("div", { class: "cw-greeting", role: "status", hidden: true }, [
      h("p", { class: "cw-greeting__title" }),
      h("p", { class: "cw-greeting__text" }),
      h(
        "button",
        { class: "cw-greeting__close", type: "button", "aria-label": "Dismiss" },
        icon(ICONS.close),
      ),
    ]);
    this.#greeting.querySelector(".cw-greeting__close")!.addEventListener("click", () => {
      this.#greeting.hidden = true;
    });
    this.#greeting.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".cw-greeting__close")) return;
      this.openChat();
    });

    this.#title = h("div", { class: "cw-header__title" });
    this.#subtitle = h("div", { class: "cw-header__subtitle", hidden: true });
    this.#headerAvatar = h("div", { class: "cw-header__avatar" });
    const header = h("div", { class: "cw-header" }, [
      this.#headerAvatar,
      h("div", { class: "cw-header__text" }, [this.#title, this.#subtitle]),
      h("div", { class: "cw-header__actions" }, [
        actionButton("restart", ICONS.restart, () => void this.restart()),
        actionButton("clear", ICONS.clear, () => this.clear()),
        actionButton("close", ICONS.close, () => this.closeChat()),
      ]),
    ]);

    this.#banner = h("div", { class: "cw-banner", role: "status", hidden: true });

    this.#typing = h("div", { class: "cw-typing", role: "status", hidden: true }, [
      h("span"),
      h("span"),
      h("span"),
    ]);
    this.#log = h(
      "div",
      { class: "cw-log", role: "log", "aria-live": "polite", "aria-relevant": "additions" },
      this.#typing,
    );

    this.#input = h("textarea", { class: "cw-input", rows: "1" });
    this.#input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.#submit();
      }
    });
    this.#input.addEventListener("input", () => this.#autosize());
    this.#sendBtn = h("button", { class: "cw-send", type: "button" }, icon(ICONS.send));
    this.#sendBtn.addEventListener("click", () => this.#submit());
    const composer = h("div", { class: "cw-composer" }, [this.#input, this.#sendBtn]);

    this.#modalBody = h("div", { class: "cw-modal__body" });
    const modalClose = h(
      "button",
      { class: "cw-modal__close", type: "button", "aria-label": "Close" },
      icon(ICONS.close),
    );
    modalClose.addEventListener("click", () => this.#closeModal());
    this.#modal = h("div", { class: "cw-modal", hidden: true }, [
      h("div", { class: "cw-modal__dialog", role: "dialog", "aria-modal": "true" }, [
        modalClose,
        this.#modalBody,
      ]),
    ]);
    this.#modal.addEventListener("click", (e) => {
      if (e.target === this.#modal) this.#closeModal();
    });

    this.#panel = h(
      "div",
      { class: "cw-panel", role: "dialog", "aria-modal": "false", hidden: true },
      [header, this.#banner, this.#log, composer, this.#modal],
    );
    this.#panel.setAttribute("aria-labelledby", "cw-title");
    this.#title.id = "cw-title";
    this.#panel.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!this.#modal.hidden) this.#closeModal();
      else this.closeChat();
    });

    this.#root.append(this.#launcher, this.#greeting, this.#panel);
  }
}
