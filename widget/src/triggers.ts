import type { TriggerConfig } from "./config";

export interface TriggerHandlers {
  fire(trigger: TriggerConfig, index: number): void;
}

/**
 * Proactive engagement rules: fire after a delay, when the visitor has scrolled
 * far enough, or on exit intent (pointer leaves through the top edge).
 * Each rule fires at most once per page load; with `once` (the default) also at
 * most once per browser session.
 */
export class TriggerManager {
  #cleanups: Array<() => void> = [];
  #fired = new Set<number>();
  readonly #storageKey: string;
  readonly #persist: boolean;
  /** In-memory record used when storage is off (consent not given). */
  static #memory = new Set<string>();

  constructor(storageKey: string, persist = true) {
    this.#storageKey = `${storageKey}:trigger:`;
    this.#persist = persist;
  }

  start(triggers: TriggerConfig[], handlers: TriggerHandlers): void {
    this.stop();
    if (typeof window === "undefined") return;
    triggers.forEach((trigger, index) => {
      if (!trigger || typeof trigger !== "object") return;
      if (this.#alreadyFired(trigger, index)) return;
      const fire = () => {
        if (this.#fired.has(index)) return;
        this.#fired.add(index);
        this.#remember(trigger, index);
        handlers.fire(trigger, index);
      };
      switch (trigger.on) {
        case "delay": {
          const timer = setTimeout(fire, Math.max(0, Number(trigger.value ?? 5000)));
          this.#cleanups.push(() => clearTimeout(timer));
          break;
        }
        case "scroll": {
          const threshold = Math.min(100, Math.max(0, Number(trigger.value ?? 50)));
          const onScroll = () => {
            const doc = document.documentElement;
            const scrollable = doc.scrollHeight - window.innerHeight;
            const percent = scrollable <= 0 ? 100 : (window.scrollY / scrollable) * 100;
            if (percent >= threshold) fire();
          };
          window.addEventListener("scroll", onScroll, { passive: true });
          this.#cleanups.push(() => window.removeEventListener("scroll", onScroll));
          break;
        }
        case "exit": {
          const onLeave = (event: MouseEvent) => {
            if (event.clientY <= 0) fire();
          };
          document.addEventListener("mouseleave", onLeave);
          this.#cleanups.push(() => document.removeEventListener("mouseleave", onLeave));
          break;
        }
        default:
          break;
      }
    });
  }

  stop(): void {
    this.#cleanups.forEach((cleanup) => cleanup());
    this.#cleanups = [];
    this.#fired.clear();
  }

  #alreadyFired(trigger: TriggerConfig, index: number): boolean {
    if (trigger.once === false) return false;
    const key = this.#storageKey + index;
    if (TriggerManager.#memory.has(key)) return true;
    if (!this.#persist) return false;
    try {
      return sessionStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  }

  #remember(trigger: TriggerConfig, index: number): void {
    if (trigger.once === false) return;
    const key = this.#storageKey + index;
    TriggerManager.#memory.add(key);
    if (!this.#persist) return;
    try {
      sessionStorage.setItem(key, "1");
    } catch {
      // ignore
    }
  }

  /** Remove every stored "already fired" marker for this widget. */
  static forget(storageKey: string): void {
    const prefix = `${storageKey}:trigger:`;
    for (const key of [...TriggerManager.#memory]) {
      if (key.startsWith(prefix)) TriggerManager.#memory.delete(key);
    }
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
        const key = sessionStorage.key(i);
        if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
      }
    } catch {
      // ignore
    }
  }
}
