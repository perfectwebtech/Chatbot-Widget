import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TriggerConfig } from "../src/config";
import { TriggerManager } from "../src/triggers";

describe("TriggerManager", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    TriggerManager.forget("k");
  });
  afterEach(() => vi.useRealTimers());

  it("fires a delay trigger once and remembers it for the session", () => {
    const fire = vi.fn();
    const triggers: TriggerConfig[] = [{ on: "delay", value: 1000, action: "open" }];
    const manager = new TriggerManager("k");
    manager.start(triggers, { fire });
    vi.advanceTimersByTime(999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledWith(triggers[0], 0);
    expect(sessionStorage.getItem("k:trigger:0")).toBe("1");

    const again = vi.fn();
    new TriggerManager("k").start(triggers, { fire: again });
    vi.advanceTimersByTime(5000);
    expect(again).not.toHaveBeenCalled();
  });

  it("fires every time when once is false", () => {
    const fire = vi.fn();
    const triggers: TriggerConfig[] = [{ on: "delay", value: 10, action: "open", once: false }];
    new TriggerManager("k").start(triggers, { fire });
    vi.advanceTimersByTime(10);
    new TriggerManager("k").start(triggers, { fire });
    vi.advanceTimersByTime(10);
    expect(fire).toHaveBeenCalledTimes(2);
    expect(sessionStorage.length).toBe(0);
  });

  it("fires on scroll depth and exit intent, and stop() removes listeners", () => {
    const fire = vi.fn();
    const triggers: TriggerConfig[] = [
      { on: "scroll", value: 50, action: "greeting", text: "hi" },
      { on: "exit", action: "message", text: "wait" },
    ];
    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 2000,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", { value: 1000, configurable: true });
    const manager = new TriggerManager("k");
    manager.start(triggers, { fire });

    Object.defineProperty(window, "scrollY", { value: 100, configurable: true });
    window.dispatchEvent(new Event("scroll"));
    expect(fire).not.toHaveBeenCalled();
    Object.defineProperty(window, "scrollY", { value: 600, configurable: true });
    window.dispatchEvent(new Event("scroll"));
    expect(fire).toHaveBeenCalledWith(triggers[0], 0);

    document.dispatchEvent(new MouseEvent("mouseleave", { clientY: 300 }));
    expect(fire).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new MouseEvent("mouseleave", { clientY: 0 }));
    expect(fire).toHaveBeenCalledWith(triggers[1], 1);

    manager.stop();
    sessionStorage.clear();
    window.dispatchEvent(new Event("scroll"));
    document.dispatchEvent(new MouseEvent("mouseleave", { clientY: 0 }));
    expect(fire).toHaveBeenCalledTimes(2);
  });
});
