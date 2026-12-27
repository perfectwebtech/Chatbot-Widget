import { isRtlLocale, LOCALES, messagesForLocale } from "./locales/index";
import type { WidgetEvent } from "./types";

export type TransportKind = "rest" | "socketio";

export interface WidgetMessages {
  inputPlaceholder: string;
  fallback: string;
  dropdownPlaceholder: string;
  restart: string;
  clear: string;
  close: string;
  open: string;
  send: string;
  typing: string;
  expandChart: string;
  previous: string;
  next: string;
  downloadPdf: string;
  locationDenied: string;
  retry: string;
  offline: string;
  feedbackUp: string;
  feedbackDown: string;
  feedbackThanks: string;
  /** `{count}` placeholder. */
  unread: string;
  handoffRequested: string;
  /** `{agent}` placeholder. */
  handoffActive: string;
  /** `{agent}` placeholder. */
  handoffEnded: string;
  liveAgent: string;
  dismiss: string;
  openImage: string;
  sessionExpired: string;
  voiceStart: string;
  voiceStop: string;
  attachFile: string;
  /** `{name}` placeholder. */
  uploading: string;
  /** `{name}` placeholder. */
  uploadFailed: string;
  /** `{name}` and `{max}` placeholders. */
  uploadTooLarge: string;
  uploadTypeRejected: string;
}

export interface UploadConfig {
  /** Multipart endpoint; the file is posted as `file` with the sender id as `sender`. Enables the attach button. */
  url?: string;
  /** Reject larger files client-side. */
  maxBytes: number;
  /** `accept` list for the file picker, e.g. `"image/*,.pdf"`. Empty allows everything. */
  accept: string;
  /**
   * Message sent to the bot after a successful upload. `{url}`, `{name}`, `{type}` and
   * `{size}` are replaced with JSON-escaped values from the upload response / file.
   */
  payload: string;
}

export interface FeedbackConfig {
  /** Show thumbs up / down under bot text replies. */
  enabled: boolean;
  /** Also tell the bot: sends `/{intent}{"vote":"up"|"down"}` silently. */
  send: boolean;
  intent: string;
}

export interface TriggerConfig {
  /** `delay`: after `value` ms. `scroll`: once `value` % of the page is scrolled. `exit`: exit intent. */
  on: "delay" | "scroll" | "exit";
  value?: number;
  /**
   * `open`: open the chat. `greeting`: show the greeting bubble with `text`.
   * `message`: show `text` as a bot message (and the greeting bubble while closed).
   * `payload`: send `payload` to the bot silently.
   */
  action: "open" | "greeting" | "message" | "payload";
  text?: string;
  payload?: string;
  /** Fire at most once per browser session (default true). */
  once?: boolean;
}

export interface GreetingConfig {
  enabled: boolean;
  title: string;
  text: string;
  /** How long the greeting bubble stays visible. 0 keeps it until dismissed. */
  durationMs: number;
}

export interface WidgetConfig {
  /**
   * REST: full webhook URL, e.g. `https://bot.example.com/webhooks/rest/webhook`.
   * Socket.IO: server origin, e.g. `https://bot.example.com`.
   */
  serverUrl: string;
  transport: TransportKind;
  /**
   * REST only: request `?stream=true` and render token chunks as they arrive.
   * Needs Rasa Pro ≥ 3.17 with a streaming-capable action executor. Leave off for Rasa OSS.
   */
  streaming: boolean;
  /** Socket.IO only: `socketio_path` from credentials.yml. */
  socketPath: string;
  /** Socket.IO only: `metadata_key` from credentials.yml (`customData` for rasa-webchat bots). */
  socketMetadataKey: string;
  /** Socket.IO only: `user_message_evt` from credentials.yml. */
  socketUserEvent: string;
  /** Socket.IO only: `bot_message_evt` from credentials.yml. */
  socketBotEvent: string;
  /**
   * Sent as the `token` query parameter. Rasa itself does not authenticate the REST
   * webhook; use this with a reverse proxy or API gateway that checks it.
   */
  authToken?: string;
  /**
   * JWT sent as `Authorization: Bearer` (REST, for a gateway in front of Rasa) and as
   * the Socket.IO `auth.token` (checked by Rasa when `jwt_key` is set in credentials.yml).
   * May be a function, sync or async, so tokens can be refreshed.
   */
  jwt?: string | (() => string | Promise<string>);
  /** Extra data sent with every message (REST `metadata`, Socket.IO `customData`). */
  metadata?: Record<string, unknown> | (() => Record<string, unknown>);
  /**
   * Gateway endpoint that issues a session token (see `examples/gateway`). When set the
   * widget fetches and refreshes the token itself, uses the sender id it carries, and
   * sends it as `Authorization: Bearer`. Overrides `jwt` and `senderId`.
   */
  tokenUrl?: string;
  /**
   * Remote configuration URL, fetched once on start. `{key}` is replaced with `widgetKey`
   * (otherwise `?key=` is appended). Remote values sit between the defaults and anything
   * set on the element, so attributes and `init()` options still win.
   */
  configUrl?: string;
  /** Tenant / site key sent to `configUrl` and `tokenUrl`. */
  widgetKey?: string;
  /**
   * False until the visitor has consented to storage: nothing is written to
   * localStorage / sessionStorage, the conversation lives in memory only. Flip it to
   * true after your consent banner is accepted; the running conversation is then persisted.
   */
  storageConsent: boolean;
  /** Fixed conversation id. When omitted one is generated (and persisted if enabled). */
  senderId?: string;
  /** Keep the same conversation id across page loads via localStorage. */
  persistSession: boolean;
  /**
   * Keep the transcript across page loads and in sync between open tabs.
   * Needs `persistSession`.
   */
  persistHistory: boolean;
  /** Most recent entries kept in the transcript. */
  historyLimit: number;
  /** Drop a stored transcript older than this. 0 keeps it forever. */
  historyTtlMs: number;
  storageKey: string;
  requestTimeoutMs: number;
  /** Payload sent automatically the first time the chat opens, e.g. `/greet`. */
  initialPayload?: string;

  botName: string;
  launcherAvatar?: string;
  botAvatar?: string;
  userAvatar?: string;
  greeting: GreetingConfig;
  openOnLoad: boolean;
  position: "right" | "left";
  theme: "auto" | "light" | "dark";
  /** Primary brand colour; every other colour derives from the CSS custom properties. */
  primaryColor?: string;
  /**
   * BCP 47 tag. Picks the built-in string pack, the text direction and the time
   * format. Defaults to the page's `<html lang>`, then the browser language.
   */
  locale?: string;
  /** Text direction; `auto` derives it from `locale`. */
  dir: "auto" | "ltr" | "rtl";
  /** Show the time under every message. */
  showTimestamps: boolean;
  /** Count bot replies that arrive while the chat is closed on the launcher. */
  unreadBadge: boolean;
  feedback: FeedbackConfig;
  triggers: TriggerConfig[];
  /**
   * End the conversation after this much inactivity (ms); 0 disables. Rasa itself only
   * expires a session on the next message (`session_expiration_time`), so this is the
   * visible counterpart.
   */
  idleTimeoutMs: number;
  /** What happens on idle timeout: a notice only, `restart` (tells Rasa) or `clear`. */
  idleAction: "notice" | "restart" | "clear";
  /** Microphone button that dictates into the composer (Web Speech API, where available). */
  voiceInput: boolean;
  /** Send the dictated text as soon as recognition ends instead of leaving it in the composer. */
  voiceAutoSend: boolean;
  upload: UploadConfig;
  messages: WidgetMessages;

  debug: boolean;
  onEvent?: (event: WidgetEvent) => void;
}

export type PartialWidgetConfig = Partial<
  Omit<WidgetConfig, "messages" | "greeting" | "feedback" | "upload">
> & {
  messages?: Partial<WidgetMessages>;
  greeting?: Partial<GreetingConfig>;
  feedback?: Partial<FeedbackConfig>;
  upload?: Partial<UploadConfig>;
};

export const DEFAULT_MESSAGES: WidgetMessages = LOCALES.en!;

export const DEFAULT_CONFIG: WidgetConfig = {
  serverUrl: "http://localhost:5005/webhooks/rest/webhook",
  transport: "rest",
  streaming: false,
  socketPath: "/socket.io",
  socketMetadataKey: "metadata",
  socketUserEvent: "user_uttered",
  socketBotEvent: "bot_uttered",
  storageConsent: true,
  persistSession: true,
  persistHistory: true,
  historyLimit: 50,
  historyTtlMs: 24 * 60 * 60 * 1000,
  storageKey: "chatbot-widget",
  requestTimeoutMs: 30_000,
  botName: "Assistant",
  greeting: {
    enabled: true,
    title: "Hey there 👋",
    text: "How can I help you today?",
    durationMs: 6000,
  },
  openOnLoad: false,
  position: "right",
  theme: "auto",
  dir: "auto",
  showTimestamps: false,
  unreadBadge: true,
  feedback: { enabled: false, send: true, intent: "feedback" },
  triggers: [],
  idleTimeoutMs: 0,
  idleAction: "notice",
  voiceInput: false,
  voiceAutoSend: false,
  upload: {
    maxBytes: 10 * 1024 * 1024,
    accept: "",
    payload: '/upload{"url":{url},"name":{name},"type":{type},"size":{size}}',
  },
  messages: DEFAULT_MESSAGES,
  debug: false,
};

/** `<html lang>` first, then the browser language. */
export function detectLocale(): string {
  if (typeof document !== "undefined") {
    const lang = document.documentElement?.lang?.trim();
    if (lang) return lang;
  }
  if (typeof navigator !== "undefined" && navigator.language) return navigator.language;
  return "en";
}

/** Effective text direction for a resolved config. */
export function resolveDir(config: Pick<WidgetConfig, "dir" | "locale">): "ltr" | "rtl" {
  if (config.dir === "ltr" || config.dir === "rtl") return config.dir;
  return isRtlLocale(config.locale) ? "rtl" : "ltr";
}

/** Deep-merge user options over the defaults. */
export function resolveConfig(overrides: PartialWidgetConfig = {}): WidgetConfig {
  const { messages, greeting, feedback, upload, ...rest } = overrides;
  const locale = rest.locale ?? detectLocale();
  const resolved: WidgetConfig = {
    ...DEFAULT_CONFIG,
    ...stripUndefined(rest),
    locale,
    messages: {
      ...DEFAULT_MESSAGES,
      ...messagesForLocale(locale),
      ...stripUndefined(messages ?? {}),
    },
    greeting: { ...DEFAULT_CONFIG.greeting, ...stripUndefined(greeting ?? {}) },
    feedback: { ...DEFAULT_CONFIG.feedback, ...stripUndefined(feedback ?? {}) },
    upload: { ...DEFAULT_CONFIG.upload, ...stripUndefined(upload ?? {}) },
  };
  if (!Array.isArray(resolved.triggers)) resolved.triggers = [];
  if (!resolved.storageConsent) resolved.persistSession = false;
  if (!resolved.persistSession) resolved.persistHistory = false;
  return resolved;
}

const REMOTE_BLOCKLIST = new Set(["onEvent", "jwt", "metadata", "configUrl"]);

/**
 * Keep only plain-data keys a remote configuration may set: no callbacks, and no
 * second `configUrl` (prevents redirect chains). Unknown keys are dropped.
 */
export function sanitizeRemoteConfig(input: unknown): PartialWidgetConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (REMOTE_BLOCKLIST.has(key) || typeof value === "function") continue;
    if (!(key in DEFAULT_CONFIG) && !OPTIONAL_KEYS.has(key)) continue;
    out[key] = value;
  }
  return out as PartialWidgetConfig;
}

const OPTIONAL_KEYS = new Set([
  "authToken",
  "senderId",
  "initialPayload",
  "launcherAvatar",
  "botAvatar",
  "userAvatar",
  "primaryColor",
  "locale",
  "tokenUrl",
  "widgetKey",
]);

/** Build the remote configuration URL for a key. */
export function remoteConfigUrl(configUrl: string, key: string | undefined): string {
  if (configUrl.includes("{key}")) return configUrl.replace("{key}", encodeURIComponent(key ?? ""));
  if (!key) return configUrl;
  const url = new URL(configUrl, typeof location !== "undefined" ? location.href : undefined);
  url.searchParams.set("key", key);
  return url.toString();
}

function stripUndefined<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out as T;
}

/**
 * Read configuration from `data-*` attributes, e.g. on the `<script>` tag or the element.
 * `data-server-url="…" data-bot-name="…" data-transport="socketio" data-streaming="true"`.
 * Nested keys use a dot: `data-greeting.text="…"`, `data-messages.fallback="…"`.
 */
export function configFromDataset(dataset: DOMStringMap): PartialWidgetConfig {
  const out: Record<string, unknown> = {};
  for (const [rawKey, rawValue] of Object.entries(dataset)) {
    if (rawValue === undefined) continue;
    const value = coerce(rawValue);
    const path = rawKey.split(".");
    let target = out;
    for (let i = 0; i < path.length - 1; i += 1) {
      const segment = path[i]!;
      target[segment] = (target[segment] as Record<string, unknown> | undefined) ?? {};
      target = target[segment] as Record<string, unknown>;
    }
    target[path[path.length - 1]!] = value;
  }
  return out as PartialWidgetConfig;
}

function coerce(value: string): unknown {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value !== "" && !Number.isNaN(Number(value)) && /^-?\d+(\.\d+)?$/.test(value)) {
    return Number(value);
  }
  if (
    (value.startsWith("{") && value.endsWith("}")) ||
    (value.startsWith("[") && value.endsWith("]"))
  ) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}
