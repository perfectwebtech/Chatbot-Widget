import type { HandoffState, RasaMessage } from "./types";

export interface HistoryEntry {
  id: string;
  role: "user" | "bot";
  /** Unix epoch milliseconds. */
  ts: number;
  /** User text, or the streamed text of a bot message. */
  text?: string;
  /** Full bot message for rich replies. */
  message?: RasaMessage;
  /** A file the user uploaded. */
  file?: { url: string; name: string };
}

export interface HistorySnapshot {
  version: 1;
  senderId: string;
  savedAt: number;
  entries: HistoryEntry[];
  handoff?: HandoffState;
}

export type HistoryBroadcast =
  | { type: "append"; entry: HistoryEntry }
  | { type: "clear" }
  | { type: "handoff"; state: HandoffState | null };

export interface HistoryStoreOptions {
  /** localStorage key; the BroadcastChannel is named `${key}:sync`. */
  key: string;
  senderId: string;
  /** Oldest entries are dropped beyond this count. */
  limit: number;
  /** A snapshot older than this is discarded on load. 0 disables expiry. */
  ttlMs: number;
  /** Persist to localStorage. */
  persist: boolean;
  /** Mirror changes to other tabs over BroadcastChannel (default: same as `persist`). */
  sync?: boolean;
  /** Called for changes made by other tabs. */
  onRemote?: (event: HistoryBroadcast) => void;
}

/**
 * Conversation transcript shared across page loads (localStorage) and open
 * tabs (BroadcastChannel). Every write goes to storage first, then is announced
 * to the other tabs; remote announcements never get re-broadcast.
 */
export class HistoryStore {
  readonly #options: HistoryStoreOptions;
  #entries: HistoryEntry[] = [];
  #handoff: HandoffState | null = null;
  #channel: BroadcastChannel | null = null;

  constructor(options: HistoryStoreOptions) {
    this.#options = options;
    if ((options.sync ?? options.persist) && typeof BroadcastChannel !== "undefined") {
      try {
        this.#channel = new BroadcastChannel(`${options.key}:sync`);
        this.#channel.onmessage = (event: MessageEvent<HistoryBroadcast>) => {
          const data = event.data;
          if (!data || typeof data !== "object") return;
          if (data.type === "append") {
            this.#entries.push(data.entry);
            this.#trim();
          } else if (data.type === "clear") {
            this.#entries = [];
            this.#handoff = null;
          } else if (data.type === "handoff") {
            this.#handoff = data.state;
          }
          options.onRemote?.(data);
        };
      } catch {
        this.#channel = null;
      }
    }
  }

  get entries(): readonly HistoryEntry[] {
    return this.#entries;
  }

  get senderId(): string {
    return this.#options.senderId;
  }

  /** Take over entries kept in memory by a previous (non-persisted) store and save them. */
  adopt(entries: readonly HistoryEntry[], handoff: HandoffState | null): void {
    this.#entries = [...entries];
    this.#handoff = handoff;
    this.#trim();
    this.#write();
  }

  get handoff(): HandoffState | null {
    return this.#handoff;
  }

  /** Read the persisted snapshot for this sender. Expired or foreign snapshots are dropped. */
  load(): HistoryEntry[] {
    const { persist, key, senderId, ttlMs } = this.#options;
    this.#entries = [];
    this.#handoff = null;
    if (!persist) return [];
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(`${key}:history`);
    } catch {
      return [];
    }
    if (!raw) return [];
    try {
      const snapshot = JSON.parse(raw) as Partial<HistorySnapshot>;
      const expired = ttlMs > 0 && Date.now() - Number(snapshot.savedAt ?? 0) > ttlMs;
      if (snapshot.version !== 1 || snapshot.senderId !== senderId || expired) {
        this.#write();
        return [];
      }
      this.#entries = Array.isArray(snapshot.entries) ? snapshot.entries.filter(isEntry) : [];
      this.#handoff = snapshot.handoff ?? null;
      this.#trim();
    } catch {
      this.#entries = [];
    }
    return this.#entries;
  }

  append(entry: HistoryEntry): void {
    this.#entries.push(entry);
    this.#trim();
    this.#write();
    this.#post({ type: "append", entry });
  }

  setHandoff(state: HandoffState | null): void {
    this.#handoff = state;
    this.#write();
    this.#post({ type: "handoff", state });
  }

  clear(): void {
    this.#entries = [];
    this.#handoff = null;
    this.#write();
    this.#post({ type: "clear" });
  }

  /** Delete the persisted snapshot (used by `forget()`). */
  static remove(key: string): void {
    try {
      localStorage.removeItem(`${key}:history`);
    } catch {
      // ignore
    }
  }

  dispose(): void {
    this.#channel?.close();
    this.#channel = null;
  }

  #trim(): void {
    const { limit } = this.#options;
    if (limit > 0 && this.#entries.length > limit) {
      this.#entries.splice(0, this.#entries.length - limit);
    }
  }

  #write(): void {
    const { persist, key, senderId } = this.#options;
    if (!persist) return;
    const snapshot: HistorySnapshot = {
      version: 1,
      senderId,
      savedAt: Date.now(),
      entries: this.#entries,
      ...(this.#handoff ? { handoff: this.#handoff } : {}),
    };
    try {
      localStorage.setItem(`${key}:history`, JSON.stringify(snapshot));
    } catch {
      // quota exceeded or storage blocked: keep the in-memory copy only
    }
  }

  #post(message: HistoryBroadcast): void {
    try {
      this.#channel?.postMessage(message);
    } catch {
      // a closed channel or unserialisable payload must not break the chat
    }
  }
}

function isEntry(value: unknown): value is HistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<HistoryEntry>;
  return (
    typeof entry.id === "string" &&
    (entry.role === "user" || entry.role === "bot") &&
    typeof entry.ts === "number"
  );
}
