import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryStore, type HistoryBroadcast, type HistoryEntry } from "../src/history";

const entry = (id: string, role: "user" | "bot" = "user", ts = 1000): HistoryEntry => ({
  id,
  role,
  ts,
  text: id,
});

/** Minimal in-memory BroadcastChannel so two stores can talk inside jsdom. */
class FakeChannel {
  static channels = new Map<string, Set<FakeChannel>>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) {
    const set = FakeChannel.channels.get(name) ?? new Set();
    set.add(this);
    FakeChannel.channels.set(name, set);
  }
  postMessage(data: unknown): void {
    for (const peer of FakeChannel.channels.get(this.name) ?? []) {
      if (peer !== this) peer.onmessage?.({ data } as MessageEvent);
    }
  }
  close(): void {
    FakeChannel.channels.get(this.name)?.delete(this);
  }
}

describe("HistoryStore", () => {
  beforeEach(() => {
    localStorage.clear();
    FakeChannel.channels.clear();
    vi.stubGlobal("BroadcastChannel", FakeChannel);
  });
  afterEach(() => vi.unstubAllGlobals());

  const make = (overrides: Partial<ConstructorParameters<typeof HistoryStore>[0]> = {}) =>
    new HistoryStore({
      key: "k",
      senderId: "s1",
      limit: 3,
      ttlMs: 1000,
      persist: true,
      ...overrides,
    });

  it("round-trips entries through localStorage for the same sender", () => {
    const a = make();
    a.append(entry("1"));
    a.append(entry("2", "bot"));
    const b = make();
    expect(b.load().map((e) => e.id)).toEqual(["1", "2"]);
  });

  it("drops the snapshot for a different sender, when expired, and when malformed", () => {
    make().append(entry("1"));
    expect(make({ senderId: "other" }).load()).toEqual([]);

    make().append(entry("1"));
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 5000);
    expect(make().load()).toEqual([]);
    vi.useRealTimers();

    localStorage.setItem("k:history", "{not json");
    expect(make().load()).toEqual([]);
    localStorage.setItem(
      "k:history",
      JSON.stringify({ version: 1, senderId: "s1", savedAt: Date.now(), entries: [1, "x", {}] }),
    );
    expect(make().load()).toEqual([]);
  });

  it("keeps only the most recent `limit` entries", () => {
    const store = make();
    for (const id of ["1", "2", "3", "4", "5"]) store.append(entry(id));
    expect(store.entries.map((e) => e.id)).toEqual(["3", "4", "5"]);
    expect(
      make()
        .load()
        .map((e) => e.id),
    ).toEqual(["3", "4", "5"]);
  });

  it("syncs appends, clears and handoff across tabs without echoing back", () => {
    const seenB: HistoryBroadcast[] = [];
    const seenA: HistoryBroadcast[] = [];
    const a = make({ onRemote: (e) => seenA.push(e) });
    const b = make({ onRemote: (e) => seenB.push(e) });
    a.append(entry("1"));
    expect(b.entries.map((e) => e.id)).toEqual(["1"]);
    expect(seenB).toEqual([{ type: "append", entry: entry("1") }]);
    expect(seenA).toEqual([]);

    b.setHandoff({ status: "active", agent: { name: "Maria" } });
    expect(a.handoff?.agent?.name).toBe("Maria");

    a.clear();
    expect(b.entries).toEqual([]);
    expect(b.handoff).toBeNull();
    expect(seenB.at(-1)).toEqual({ type: "clear" });
  });

  it("stays in memory when storage is unavailable", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const store = make();
    expect(() => store.append(entry("1"))).not.toThrow();
    expect(store.entries).toHaveLength(1);
    setItem.mockRestore();
  });

  it("does not touch storage when persist is off", () => {
    const store = make({ persist: false });
    store.append(entry("1"));
    expect(localStorage.getItem("k:history")).toBeNull();
    expect(store.load()).toEqual([]);
  });
});
