import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { init, register, type ChatbotWidgetElement } from "../src/index";
import type { WidgetEvent } from "../src/types";

function mockFetch(responder: (message: string) => unknown) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { message: string };
    const out = responder(body.message);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const sentMessages = (spy: ReturnType<typeof mockFetch>) =>
  spy.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)).message);

describe("Tier 2 features", () => {
  let fetchSpy: ReturnType<typeof mockFetch>;
  const mounted: ChatbotWidgetElement[] = [];
  const mount = (config: Parameters<typeof init>[0]) => {
    const widget = init({
      serverUrl: "https://bot/webhooks/rest/webhook",
      greeting: { enabled: false },
      ...config,
    });
    mounted.push(widget);
    return widget;
  };
  const $ = (w: ChatbotWidgetElement, selector: string) =>
    w.shadowRoot!.querySelector<HTMLElement>(selector);
  const $$ = (w: ChatbotWidgetElement, selector: string) =>
    Array.from(w.shadowRoot!.querySelectorAll<HTMLElement>(selector));

  beforeEach(() => {
    register();
    localStorage.clear();
    sessionStorage.clear();
    fetchSpy = mockFetch((message) => {
      if (message === "fail") return new Response("x", { status: 500 });
      if (message === "handoff")
        return [
          { text: "Let me get a colleague." },
          { custom: { payload: "handoff", data: { status: "active", agent: { name: "Maria" } } } },
        ];
      if (message === "location") return [{ custom: { payload: "location" } }];
      return [{ text: `echo: ${message}` }];
    });
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    mounted.splice(0).forEach((w) => w.remove());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("restores the transcript on the next mount and does not resend initialPayload", async () => {
    const first = mount({ initialPayload: "/greet" });
    first.openChat();
    await flush();
    await first.send("hello");
    await flush();
    expect(sentMessages(fetchSpy)).toEqual(["/greet", "hello"]);
    expect(first.history.map((e) => e.role)).toEqual(["bot", "user", "bot"]);
    first.remove();

    const events: WidgetEvent[] = [];
    const second = mount({ initialPayload: "/greet", onEvent: (e) => events.push(e) });
    expect($$(second, ".cw-bubble--user").map((n) => n.textContent)).toEqual(["hello"]);
    expect($$(second, ".cw-bubble--bot").map((n) => n.textContent?.trim())).toEqual([
      "echo: /greet",
      "echo: hello",
    ]);
    expect(events.find((e) => e.type === "history-restored")).toEqual({
      type: "history-restored",
      count: 3,
    });
    second.openChat();
    await flush();
    expect(sentMessages(fetchSpy)).toEqual(["/greet", "hello"]);
    expect(events.filter((e) => e.type === "message-received")).toHaveLength(0);
  });

  it("clear() wipes the stored transcript too, and persistHistory=false stores nothing", async () => {
    const widget = mount({});
    await widget.send("a");
    await flush();
    expect(localStorage.getItem("chatbot-widget:history")).toContain('"echo: a"');
    widget.clear();
    expect(JSON.parse(localStorage.getItem("chatbot-widget:history")!).entries).toEqual([]);
    widget.remove();

    const quiet = mount({ persistHistory: false, storageKey: "quiet" });
    await quiet.send("b");
    await flush();
    expect(localStorage.getItem("quiet:history")).toBeNull();
    // still available in memory for exportTranscript()
    expect(quiet.history.map((e) => e.role)).toEqual(["user", "bot"]);
  });

  it("does not re-prompt for geolocation when replaying a stored transcript", async () => {
    const getCurrentPosition = vi.fn();
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition } });
    const first = mount({});
    await first.send("location");
    await flush();
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    first.remove();
    mount({});
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it("shows thumbs on bot text, emits feedback and sends the vote intent silently", async () => {
    const events: WidgetEvent[] = [];
    const widget = mount({ feedback: { enabled: true }, onEvent: (e) => events.push(e) });
    await widget.send("hi");
    await flush();
    const up = $(widget, ".cw-feedback__btn--up")!;
    expect(up.getAttribute("aria-label")).toBe("Helpful");
    up.click();
    await flush();
    expect($(widget, ".cw-feedback__thanks")!.textContent).toBe("Thanks for your feedback");
    // the voted row keeps only the thank-you note; the bot's reply to the vote gets its own bar
    expect($$(widget, ".cw-row--bot")[0]!.querySelectorAll(".cw-feedback__btn")).toHaveLength(0);
    const feedback = events.find((e) => e.type === "feedback");
    expect(feedback).toMatchObject({ type: "feedback", vote: "up", text: "echo: hi" });
    expect(sentMessages(fetchSpy)).toEqual(["hi", '/feedback{"vote":"up"}']);
    // the silent vote does not add a user bubble
    expect($$(widget, ".cw-bubble--user")).toHaveLength(1);
  });

  it("feedback.send=false only emits the event", async () => {
    const widget = mount({ feedback: { enabled: true, send: false } });
    await widget.send("hi");
    await flush();
    $(widget, ".cw-feedback__btn--down")!.click();
    await flush();
    expect(sentMessages(fetchSpy)).toEqual(["hi"]);
  });

  it("adds a retry chip to the fallback that resends the failed payload silently", async () => {
    const widget = mount({});
    await widget.send("fail");
    await flush();
    const retry = $(widget, ".cw-chip--retry")!;
    expect(retry.textContent).toBe("Retry");
    fetchSpy.mockImplementation(
      async () =>
        new Response(JSON.stringify([{ text: "recovered" }]), {
          headers: { "Content-Type": "application/json" },
        }),
    );
    retry.click();
    await flush();
    await flush();
    expect($(widget, ".cw-chip--retry")).toBeNull();
    expect($$(widget, ".cw-bubble--user")).toHaveLength(1);
    expect($$(widget, ".cw-bubble--bot").at(-1)!.textContent?.trim()).toBe("recovered");
  });

  it("renders timestamps in the configured locale", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-02T15:04:00Z"));
    const widget = mount({ showTimestamps: true, locale: "en-GB" });
    const sending = widget.send("hi");
    await vi.runAllTimersAsync();
    await sending;
    const times = $$(widget, "time.cw-time");
    expect(times).toHaveLength(2);
    expect(times[0]!.getAttribute("datetime")).toBe("2026-01-02T15:04:00.000Z");
    expect(times[0]!.textContent).toMatch(/\d{2}:\d{2}/);
  });

  it("switches to the agent on a handoff payload, persists it, and reverts on ended", async () => {
    const events: WidgetEvent[] = [];
    const widget = mount({ botName: "Ava", onEvent: (e) => events.push(e) });
    await widget.send("handoff");
    await flush();
    expect($(widget, ".cw-header__title")!.textContent).toBe("Maria");
    expect($(widget, ".cw-header__subtitle")!.textContent).toBe("Live agent");
    expect(widget.getAttribute("handoff")).toBe("active");
    expect($(widget, ".cw-system")!.textContent).toBe("You are now chatting with Maria");
    expect(events.find((e) => e.type === "handoff")).toMatchObject({
      type: "handoff",
      state: { status: "active" },
    });
    widget.remove();

    const restored = mount({ botName: "Ava" });
    expect(restored.handoff?.agent?.name).toBe("Maria");
    expect($(restored, ".cw-header__title")!.textContent).toBe("Maria");
    restored.setHandoff({ status: "ended", agent: { name: "Maria" } });
    expect(restored.handoff).toBeNull();
    expect($(restored, ".cw-header__title")!.textContent).toBe("Ava");
    expect($$(restored, ".cw-system").at(-1)!.textContent).toBe(
      "The conversation with Maria has ended",
    );
    expect(restored.hasAttribute("handoff")).toBe(false);
  });

  it("drops handoff payloads with unsafe avatars and unknown statuses", () => {
    const widget = mount({});
    widget.receive([
      {
        custom: {
          payload: "handoff",
          data: { status: "active", agent: { name: "X", avatar: "javascript:alert(1)" } },
        },
      },
    ]);
    expect(widget.handoff?.agent?.avatar).toBeUndefined();
    expect($(widget, ".cw-header__avatar img")).toBeNull();
    widget.receive([{ custom: { payload: "handoff", data: { status: "weird" } } }]);
    expect(widget.handoff?.status).toBe("active");
  });

  it("counts unread replies on the launcher while closed and clears on open", async () => {
    const events: WidgetEvent[] = [];
    const widget = mount({ onEvent: (e) => events.push(e) });
    widget.receive([{ text: "one" }, { text: "two" }]);
    expect($(widget, ".cw-launcher__badge")!.hidden).toBe(false);
    expect($(widget, ".cw-launcher__badge")!.textContent).toBe("2");
    expect($(widget, ".cw-launcher")!.getAttribute("aria-label")).toBe("Open chat (2 unread)");
    expect(widget.unreadCount).toBe(2);
    widget.openChat();
    expect(widget.unreadCount).toBe(0);
    expect($(widget, ".cw-launcher__badge")!.hidden).toBe(true);
    widget.receive([{ text: "three" }]);
    expect(widget.unreadCount).toBe(0);
    expect(
      events.filter((e) => e.type === "unread").map((e) => (e as { count: number }).count),
    ).toEqual([2, 0]);
  });

  it("applies locale strings and RTL direction, loading packs lazily", async () => {
    const widget = mount({ locale: "ar" });
    // English until the Arabic chunk arrives, then re-applied automatically
    await vi.waitFor(() =>
      expect($(widget, ".cw-input")!.getAttribute("placeholder")).toBe("اكتب رسالة…"),
    );
    expect(widget.getAttribute("dir")).toBe("rtl");
    expect($(widget, ".cw-panel")!.getAttribute("dir")).toBe("rtl");
    expect($(widget, ".cw-panel")!.getAttribute("lang")).toBe("ar");
    widget.config = { locale: "de", dir: "ltr" };
    expect(widget.getAttribute("dir")).toBe("ltr");
    await vi.waitFor(() =>
      expect($(widget, ".cw-action--close")!.getAttribute("aria-label")).toBe("Chat schließen"),
    );
  });

  it("runs proactive triggers: message shows the greeting bubble and an unread reply", async () => {
    vi.useFakeTimers();
    const events: WidgetEvent[] = [];
    const widget = mount({
      greeting: { enabled: false, durationMs: 0 },
      triggers: [
        { on: "delay", value: 500, action: "message", text: "Need a hand?" },
        { on: "delay", value: 800, action: "payload", payload: "/nudge" },
      ],
      onEvent: (e) => events.push(e),
    });
    expect($(widget, ".cw-greeting")!.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect($(widget, ".cw-greeting")!.hidden).toBe(false);
    expect($(widget, ".cw-greeting__text")!.textContent).toBe("Need a hand?");
    expect($$(widget, ".cw-bubble--bot").at(-1)!.textContent?.trim()).toBe("Need a hand?");
    expect(widget.unreadCount).toBe(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(sentMessages(fetchSpy)).toEqual(["/nudge"]);
    expect(events.filter((e) => e.type === "trigger")).toHaveLength(2);
    expect(sessionStorage.getItem("chatbot-widget:trigger:1")).toBe("1");
  });
});
