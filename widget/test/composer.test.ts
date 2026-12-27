import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesAccept } from "../src/renderers/index";
import { init, register, type ChatbotWidgetElement } from "../src/index";
import type { WidgetEvent } from "../src/types";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Let pending promises and zero-delay timers settle under fake timers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await vi.advanceTimersByTimeAsync(1);
}

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = "";
  interimResults = false;
  continuous = false;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null =
    null;
  onend: (() => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  started = 0;
  stopped = 0;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start(): void {
    this.started += 1;
  }
  stop(): void {
    this.stopped += 1;
    this.onend?.();
  }
  abort(): void {
    this.onend?.();
  }
  say(...parts: string[]): void {
    this.onresult?.({ results: parts.map((transcript) => [{ transcript }]) });
  }
}

describe("composer features", () => {
  const mounted: ChatbotWidgetElement[] = [];
  const events: WidgetEvent[] = [];
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const $ = (w: ChatbotWidgetElement, selector: string) =>
    w.shadowRoot!.querySelector<HTMLElement>(selector);
  const $$ = (w: ChatbotWidgetElement, selector: string) =>
    Array.from(w.shadowRoot!.querySelectorAll<HTMLElement>(selector));
  const mount = (config: Parameters<typeof init>[0] = {}) => {
    const widget = init({
      serverUrl: "https://bot/webhooks/rest/webhook",
      greeting: { enabled: false },
      persistSession: false,
      onEvent: (event) => events.push(event),
      ...config,
    });
    mounted.push(widget);
    return widget;
  };

  beforeEach(() => {
    register();
    vi.useFakeTimers();
    events.length = 0;
    requests.length = 0;
    FakeRecognition.instances.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        requests.push({ url, init });
        if (url.endsWith("/upload")) {
          const file = (init.body as FormData).get("file") as File;
          if (file.name === "fail.txt") return new Response("nope", { status: 500 });
          return json({ url: `https://files/${file.name}`, name: file.name });
        }
        const body = JSON.parse(String(init.body)) as { message: string };
        return json([{ text: `echo: ${body.message}` }]);
      }),
    );
  });
  afterEach(() => {
    for (const w of mounted.splice(0)) w.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("ends the conversation after the idle timeout and tells the user", async () => {
    const w = mount({ idleTimeoutMs: 60_000, idleAction: "clear" });
    w.openChat();
    expect($(w, ".cw-system")).toBeNull();
    // nothing happens while the log is empty
    await vi.advanceTimersByTimeAsync(120_000);
    expect($(w, ".cw-system")).toBeNull();

    await w.send("hello");
    await flush();
    expect($$(w, ".cw-row")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(59_000);
    expect($(w, ".cw-system")).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    expect($$(w, ".cw-row--user, .cw-row--bot")).toHaveLength(0); // cleared
    expect($(w, ".cw-system")?.textContent).toContain("period of inactivity");
    expect(events.find((e) => e.type === "idle")).toEqual({ type: "idle", action: "clear" });
    expect(w.history).toHaveLength(0);
  });

  it("restart action tells Rasa and keeps the notice", async () => {
    const w = mount({ idleTimeoutMs: 1_000, idleAction: "restart" });
    await w.send("hi");
    await flush();
    await vi.advanceTimersByTimeAsync(1_500);
    await flush();
    const messages = requests.map(
      (r) => (JSON.parse(String(r.init.body)) as { message: string }).message,
    );
    expect(messages).toEqual(["hi", "/restart"]);
    expect($(w, ".cw-system")?.textContent).toContain("inactivity");
  });

  it("shows the mic only when voice input is enabled and the browser supports it", () => {
    const without = mount({ voiceInput: true });
    expect($(without, ".cw-mic")?.hidden).toBe(true);
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    without.config = { ...without.config };
    expect($(without, ".cw-mic")?.hidden).toBe(false);
    const disabled = mount({ voiceInput: false });
    expect($(disabled, ".cw-mic")?.hidden).toBe(true);
  });

  it("dictates into the composer and can auto-send", async () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    const w = mount({ voiceInput: true, voiceAutoSend: true, locale: "de" });
    w.openChat();
    const mic = $(w, ".cw-mic") as HTMLButtonElement;
    await vi.waitFor(() => expect(mic.getAttribute("aria-label")).toBe("Nachricht diktieren"));
    mic.click();
    const rec = FakeRecognition.instances[0]!;
    expect(rec.lang).toBe("de");
    expect(rec.started).toBe(1);
    expect(mic.getAttribute("aria-pressed")).toBe("true");
    expect(mic.getAttribute("aria-label")).toBe("Zuhören beenden");
    rec.say("Hallo", " Welt");
    const input = $(w, ".cw-input") as HTMLTextAreaElement;
    expect(input.value).toBe("Hallo Welt");
    mic.click(); // stop → onend → auto send
    await flush();
    expect(mic.getAttribute("aria-pressed")).toBe("false");
    expect(input.value).toBe("");
    expect($$(w, ".cw-bubble--user").map((b) => b.textContent)).toEqual(["Hallo Welt"]);
    expect(events.filter((e) => e.type === "voice").map((e) => e.state)).toEqual(["start", "end"]);
  });

  it("uploads a file, shows it as an attachment and tells the bot", async () => {
    const w = mount({
      upload: { url: "https://gw/upload", maxBytes: 1024, accept: ".txt,image/*" },
    });
    w.openChat();
    expect($(w, ".cw-attach")?.hidden).toBe(false);
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    await w.sendFile(file);
    await flush();
    const chip = $(w, ".cw-attachment--user") as HTMLAnchorElement;
    expect(chip.tagName).toBe("A");
    expect(chip.href).toBe("https://files/notes.txt");
    expect(chip.textContent).toContain("notes.txt");
    const upload = requests.find((r) => r.url.endsWith("/upload"))!;
    expect((upload.init.body as FormData).get("sender")).toBe(w.senderId);
    const botMessage = requests
      .filter((r) => r.url.endsWith("/webhook"))
      .map((r) => (JSON.parse(String(r.init.body)) as { message: string }).message);
    expect(botMessage).toEqual([
      '/upload{"url":"https://files/notes.txt","name":"notes.txt","type":"text/plain","size":5}',
    ]);
    expect(w.history.map((e) => [e.role, e.text ?? e.message?.text, e.file?.url])).toEqual([
      ["user", "notes.txt", "https://files/notes.txt"],
      ["bot", expect.stringContaining("echo"), undefined],
    ]);
    expect(events.filter((e) => e.type === "upload").map((e) => e.state)).toEqual([
      "start",
      "done",
    ]);
  });

  it("rejects oversized or disallowed files locally and reports failed uploads", async () => {
    const w = mount({ upload: { url: "https://gw/upload", maxBytes: 3, accept: ".txt" } });
    await w.sendFile(new File(["toolong"], "big.txt", { type: "text/plain" }));
    expect($$(w, ".cw-bubble--bot").at(-1)?.textContent).toContain("too large (max 3 B)");
    w.config = { ...w.config, upload: { ...w.config.upload, maxBytes: 1024 } };
    await w.sendFile(new File(["x"], "cat.png", { type: "image/png" }));
    expect($$(w, ".cw-bubble--bot").at(-1)?.textContent).toContain("not allowed");
    expect(requests).toHaveLength(0);

    await w.sendFile(new File(["x"], "fail.txt", { type: "text/plain" }));
    await flush();
    expect($$(w, ".cw-bubble--bot").at(-1)?.textContent).toContain("upload of fail.txt failed");
    expect($(w, ".cw-attachment--error")).not.toBeNull();
    expect(events.filter((e) => e.type === "upload").map((e) => e.state)).toEqual([
      "start",
      "error",
    ]);
    expect(requests.filter((r) => r.url.endsWith("/webhook"))).toHaveLength(0);
  });

  it("matchesAccept understands extensions, wildcards and exact types", () => {
    const pdf = { name: "a.PDF", type: "application/pdf" };
    expect(matchesAccept(pdf, ".pdf")).toBe(true);
    expect(matchesAccept(pdf, "image/*")).toBe(false);
    expect(matchesAccept({ name: "x", type: "image/webp" }, "image/*, .pdf")).toBe(true);
    expect(matchesAccept(pdf, "application/pdf")).toBe(true);
    expect(matchesAccept(pdf, "")).toBe(true);
  });
});
