import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { remoteConfigUrl, sanitizeRemoteConfig } from "../src/config";
import { init, register, type ChatbotWidgetElement } from "../src/index";
import { TriggerManager } from "../src/triggers";
import type { WidgetEvent } from "../src/types";

interface Call {
  url: string;
  init: RequestInit;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("platform features", () => {
  const mounted: ChatbotWidgetElement[] = [];
  const calls: Call[] = [];
  let tokenCounter = 0;
  let clock = 1_700_000_000_000;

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
  const sent = () =>
    calls
      .filter((c) => c.url.includes("/webhooks/rest/webhook"))
      .map((c) => JSON.parse(String(c.init.body)) as { sender: string; message: string });

  beforeEach(() => {
    register();
    localStorage.clear();
    sessionStorage.clear();
    TriggerManager.forget("chatbot-widget");
    calls.length = 0;
    tokenCounter = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        calls.push({ url, init });
        if (url.includes("/config/")) {
          if (url.endsWith("/config/missing")) return new Response("nope", { status: 404 });
          return json({
            botName: "Tenant Bot",
            primaryColor: "#123456",
            onEvent: "evil",
            configUrl: "https://evil/again",
            serverUrl: "https://tenant/webhooks/rest/webhook",
            feedback: { enabled: true },
            unknownKey: 1,
          });
        }
        if (url.includes("/token")) {
          const auth = (init.headers as Record<string, string>)?.Authorization;
          tokenCounter += 1;
          const sender = auth ? auth.replace("Bearer tok-", "sender-") : `sender-${tokenCounter}`;
          return json({
            token: `tok-${sender.replace("sender-", "")}`,
            sender,
            expiresAt: clock + 900_000,
          });
        }
        const body = JSON.parse(String(init.body)) as { message: string };
        return json([{ text: `echo: ${body.message}` }]);
      }),
    );
  });

  afterEach(() => {
    mounted.splice(0).forEach((w) => w.remove());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("remote configuration", () => {
    it("builds the URL with {key} or ?key=", () => {
      expect(remoteConfigUrl("https://g/config/{key}", "a b")).toBe("https://g/config/a%20b");
      expect(remoteConfigUrl("https://g/config?v=1", "k")).toBe("https://g/config?v=1&key=k");
      expect(remoteConfigUrl("https://g/config", undefined)).toBe("https://g/config");
    });

    it("drops callbacks, nested configUrl and unknown keys", () => {
      expect(
        sanitizeRemoteConfig({
          botName: "x",
          onEvent: () => {},
          jwt: "t",
          configUrl: "https://evil",
          nope: 1,
          feedback: { enabled: true },
        }),
      ).toEqual({ botName: "x", feedback: { enabled: true } });
      expect(sanitizeRemoteConfig(null)).toEqual({});
      expect(sanitizeRemoteConfig([1])).toEqual({});
    });

    it("applies remote values under local ones and emits config-loaded", async () => {
      const events: WidgetEvent[] = [];
      const widget = mount({
        configUrl: "https://gateway/config/{key}",
        widgetKey: "acme",
        primaryColor: "#ffffff",
        onEvent: (e) => events.push(e),
      });
      expect($(widget, ".cw-header__title")!.textContent).toBe("Assistant");
      await flush();
      expect(calls[0]!.url).toBe("https://gateway/config/acme");
      expect($(widget, ".cw-header__title")!.textContent).toBe("Tenant Bot");
      // local init() values win over remote ones
      expect(widget.config.serverUrl).toBe("https://bot/webhooks/rest/webhook");
      expect(widget.config.primaryColor).toBe("#ffffff");
      expect(widget.config.feedback.enabled).toBe(true);
      expect(widget.config.configUrl).toBe("https://gateway/config/{key}");
      const loaded = events.find((e) => e.type === "config-loaded") as Extract<
        WidgetEvent,
        { type: "config-loaded" }
      >;
      expect(Object.keys(loaded.config).sort()).toEqual([
        "botName",
        "feedback",
        "primaryColor",
        "serverUrl",
      ]);
      // fetched exactly once even though config is re-applied
      widget.config = { botName: "Local" };
      await flush();
      expect(calls.filter((c) => c.url.includes("/config/"))).toHaveLength(1);
      expect($(widget, ".cw-header__title")!.textContent).toBe("Local");
    });

    it("keeps working and reports an error when the remote config fails", async () => {
      const events: WidgetEvent[] = [];
      const widget = mount({
        configUrl: "https://gateway/config/missing",
        onEvent: (e) => events.push(e),
      });
      await flush();
      expect(events.find((e) => e.type === "error")).toMatchObject({ context: "config" });
      await widget.send("hi");
      await flush();
      expect(sent().map((m) => m.message)).toEqual(["hi"]);
    });
  });

  describe("gateway session (tokenUrl)", () => {
    it("fetches a token before the first message and uses its sender id and bearer", async () => {
      const events: WidgetEvent[] = [];
      const widget = mount({
        tokenUrl: "https://gateway/token",
        widgetKey: "acme",
        onEvent: (e) => events.push(e),
      });
      await widget.send("hello");
      await flush();
      const tokenCall = calls.find((c) => c.url.includes("/token"))!;
      expect(tokenCall.url).toBe("https://gateway/token?key=acme");
      expect(tokenCall.init.method).toBe("POST");
      expect(widget.senderId).toBe("sender-1");
      expect(sent()).toEqual([{ sender: "sender-1", message: "hello", metadata: undefined }]);
      const webhook = calls.find((c) => c.url.includes("/webhooks/"))!;
      expect((webhook.init.headers as Record<string, string>).Authorization).toBe("Bearer tok-1");
      expect(events.find((e) => e.type === "session")).toMatchObject({ senderId: "sender-1" });
      expect(JSON.parse(localStorage.getItem("chatbot-widget:session")!).sender).toBe("sender-1");

      // second message reuses the session: no new token call
      await widget.send("again");
      await flush();
      expect(calls.filter((c) => c.url.includes("/token"))).toHaveLength(1);
    });

    it("refreshes an expiring token in place and keeps the sender id across mounts", async () => {
      const first = mount({ tokenUrl: "https://gateway/token" });
      await first.send("a");
      await flush();
      first.remove();

      clock += 850_000; // 50 s before expiry
      const second = mount({ tokenUrl: "https://gateway/token" });
      await second.send("b");
      await flush();
      const tokenCalls = calls.filter((c) => c.url.includes("/token"));
      expect(tokenCalls).toHaveLength(2);
      expect((tokenCalls[1]!.init.headers as Record<string, string>).Authorization).toBe(
        "Bearer tok-1",
      );
      expect(second.senderId).toBe("sender-1");
      // the restored transcript belongs to the same sender
      expect(second.history.map((e) => e.role)).toEqual(["user", "bot", "user", "bot"]);
    });
  });

  describe("consent, export and forget", () => {
    it("stores nothing until consent is granted, then persists the running conversation", async () => {
      const widget = mount({
        storageConsent: false,
        triggers: [{ on: "delay", value: 0, action: "open" }],
      });
      await widget.send("private");
      await flush();
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
      const sender = widget.senderId;
      expect(widget.history).toHaveLength(2);

      widget.grantConsent();
      expect(widget.config.storageConsent).toBe(true);
      expect(widget.senderId).toBe(sender);
      expect(localStorage.getItem("chatbot-widget:sender")).toBe(sender);
      const stored = JSON.parse(localStorage.getItem("chatbot-widget:history")!);
      expect(stored.entries.map((e: { text?: string }) => e.text ?? "")).toEqual(["private", ""]);
      await widget.send("more");
      await flush();
      expect(JSON.parse(localStorage.getItem("chatbot-widget:history")!).entries).toHaveLength(4);
    });

    it("exports the transcript as JSON and text", async () => {
      const widget = mount({ botName: "Ava" });
      await widget.send("hi");
      await flush();
      const data = JSON.parse(widget.exportTranscript());
      expect(data.senderId).toBe(widget.senderId);
      expect(data.entries.map((e: { role: string; text: string }) => [e.role, e.text])).toEqual([
        ["user", "hi"],
        ["bot", "echo: hi"],
      ]);
      const text = widget.exportTranscript("text");
      expect(text).toMatch(/^\[\d{4}-.*\] You: hi\n\[\d{4}-.*\] Ava: echo: hi$/);
    });

    it("forget() wipes storage, starts a new conversation and emits forget", async () => {
      const events: WidgetEvent[] = [];
      const widget = mount({
        tokenUrl: "https://gateway/token",
        triggers: [{ on: "delay", value: 0, action: "open" }],
        onEvent: (e) => events.push(e),
      });
      await widget.send("hi");
      await flush();
      const before = widget.senderId;
      expect(Object.keys(localStorage).sort()).toEqual([
        "chatbot-widget:history",
        "chatbot-widget:sender",
        "chatbot-widget:session",
      ]);
      expect(sessionStorage.getItem("chatbot-widget:trigger:0")).toBe("1");

      widget.forget();
      // only a fresh, anonymous conversation id remains
      expect(Object.keys(localStorage)).toEqual(["chatbot-widget:sender"]);
      expect(localStorage.getItem("chatbot-widget:sender")).not.toBe(before);
      expect(sessionStorage.length).toBe(0);
      expect(widget.history).toEqual([]);
      expect(widget.shadowRoot!.querySelectorAll(".cw-row")).toHaveLength(0);
      expect(events.at(-2)?.type).toBe("forget");

      await widget.send("fresh");
      await flush();
      expect(widget.senderId).not.toBe(before);
      expect(sent().at(-1)!.sender).toBe(widget.senderId);
    });
  });
});
