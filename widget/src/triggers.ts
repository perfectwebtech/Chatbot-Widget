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

  constructor(storageKey: string) {
    this.#storageKey = `${storageKey}:trigger:`;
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
    try {
      return sessionStorage.getItem(this.#storageKey + index) === "1";
    } catch {
      return false;
    }
  }

  #remember(trigger: TriggerConfig, index: number): void {
    if (trigger.once === false) return;
    try {
      sessionStorage.setItem(this.#storageKey + index, "1");
    } catch {
      // ignore
    }
  }
}
