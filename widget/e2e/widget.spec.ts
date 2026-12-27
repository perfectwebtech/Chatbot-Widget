import { expect, test, type Page } from "@playwright/test";

/** Query inside the widget's shadow root (Playwright pierces shadow DOM by default). */
const widget = (page: Page) => page.locator("chatbot-widget");

async function openAndSend(page: Page, text: string) {
  const w = widget(page);
  if ((await w.getAttribute("open")) === null) await w.locator(".cw-launcher").click();
  await w.locator(".cw-input").fill(text);
  await w.locator(".cw-input").press("Enter");
}

test.beforeEach(async ({ page }) => {
  page.on("dialog", (dialog) => dialog.dismiss());
});

test("loads isolated from host CSS and answers a message", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/e2e/pages/es.html");
  const w = widget(page);
  await expect(w.locator(".cw-launcher")).toBeVisible();

  // host page forces Comic Sans + red buttons; the widget must keep its own styles
  const font = await w.locator(".cw-launcher").evaluate((el) => getComputedStyle(el).fontFamily);
  expect(font).not.toContain("Comic Sans");
  const bg = await w.locator(".cw-launcher").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).not.toBe("rgb(255, 0, 0)");

  await openAndSend(page, "hello");
  await expect(w.locator(".cw-bubble--bot").first()).toContainText("Hello there");
  await expect(w.locator(".cw-bubble--bot strong")).toHaveText("there");
  expect(errors).toEqual([]);
});

test("renders every rich message type", async ({ page }) => {
  await page.goto("/e2e/pages/es.html");
  const w = widget(page);
  await openAndSend(page, "buttons");
  await expect(w.locator(".cw-chip")).toHaveCount(2);
  await w.locator(".cw-chip", { hasText: "Great" }).click();
  await expect(w.locator(".cw-bubble--user").last()).toHaveText("Great");
  await expect(w.locator(".cw-chip")).toHaveCount(0);

  await openAndSend(page, "quick");
  await expect(w.locator(".cw-buttons--row .cw-chip")).toHaveCount(2);

  await openAndSend(page, "dropdown");
  await w.locator(".cw-select").selectOption({ label: "Large" });
  await expect(w.locator(".cw-bubble--user").last()).toHaveText("Large");

  await openAndSend(page, "collapsible");
  await expect(w.locator("details")).toHaveCount(2);
  await w.locator("summary").first().click();
  await expect(w.locator(".cw-collapsible__body strong").first()).toHaveText("9–17");

  await openAndSend(page, "cards");
  await expect(w.locator(".cw-carousel__card")).toHaveCount(3);
  await w.locator(".cw-carousel__card").first().click();
  await expect(w.locator(".cw-bubble--user").last()).toHaveText("Pizza");

  await openAndSend(page, "pdf");
  await expect(w.locator(".cw-attachment")).toHaveAttribute(
    "href",
    "https://example.com/report.pdf",
  );

  await openAndSend(page, "chart");
  await expect(w.locator(".cw-chart canvas")).toBeVisible();
  await w.locator(".cw-chart__expand").click();
  await expect(w.locator(".cw-modal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(w.locator(".cw-modal")).toBeHidden();

  await openAndSend(page, "md");
  await expect(w.locator(".cw-bubble--bot table").last()).toBeVisible();
});

test("neutralises XSS in every message channel", async ({ page }) => {
  await page.goto("/e2e/pages/es.html");
  const w = widget(page);
  await openAndSend(page, "xss");
  await expect(w.locator(".cw-chip")).toHaveCount(1);
  await expect(w.locator(".cw-chip")).toHaveText('<img src=x onerror="window.__xss=4">btn');
  await expect(w.locator(".cw-image")).toHaveCount(0);
  await expect(w.locator(".cw-attachment")).toHaveCount(0);
  await expect(w.locator("details")).toHaveCount(1);
  await w.locator(".cw-chip").click();
  await page.waitForTimeout(300);
  expect(
    await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  const live = await w.locator(".cw-log").evaluate((el) => ({
    handlers: el.querySelectorAll("[onerror],[onclick],[onload],[onmouseover],script,iframe")
      .length,
    badUrls: Array.from(el.querySelectorAll("[href],[src]")).filter((n) =>
      /^\s*(javascript|data|vbscript):/i.test(
        n.getAttribute("href") ?? n.getAttribute("src") ?? "",
      ),
    ).length,
  }));
  expect(live).toEqual({ handlers: 0, badUrls: 0 });
});

test("streams tokens when streaming is enabled", async ({ page }) => {
  await page.goto("/e2e/pages/es.html?streaming=true");
  const w = widget(page);
  await openAndSend(page, "stream");
  await expect(w.locator(".cw-bubble--streaming")).toBeVisible();
  await expect(w.locator(".cw-bubble--bot").first()).toContainText("Streaming tokens one by one.");
  await expect(w.locator(".cw-bubble--bot strong").first()).toHaveText("one");
  await expect(w.locator(".cw-bubble--streaming")).toHaveCount(0);
  await expect(w.locator(".cw-chip")).toHaveText("More");
  await expect(w.locator(".cw-bubble--bot")).toHaveCount(1);
});

test("keyboard: launcher, Escape, Enter and Shift+Enter", async ({ page }) => {
  await page.goto("/e2e/pages/es.html");
  const w = widget(page);
  await w.locator(".cw-launcher").focus();
  await page.keyboard.press("Enter");
  await expect(w.locator(".cw-panel")).toBeVisible();
  await expect(w.locator(".cw-input")).toBeFocused();
  await page.keyboard.type("line one");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("line two");
  await expect(w.locator(".cw-bubble--user")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(w.locator(".cw-bubble--user")).toHaveText("line one\nline two");
  await page.keyboard.press("Escape");
  await expect(w.locator(".cw-panel")).toBeHidden();
  await expect(w.locator(".cw-launcher")).toBeFocused();
});

test("shows the fallback on server errors and recovers", async ({ page }) => {
  await page.goto("/e2e/pages/es.html");
  const w = widget(page);
  await openAndSend(page, "error");
  await expect(w.locator(".cw-bubble--bot").last()).toHaveText(/something went wrong/);
  await openAndSend(page, "hello");
  await expect(w.locator(".cw-bubble--bot").last()).toContainText("Hello there");
});

test("sends auth token, bearer JWT and metadata", async ({ page }) => {
  await page.goto("/e2e/pages/es.html");
  await page.evaluate(() => {
    const w = document.querySelector("chatbot-widget") as HTMLElement & {
      config: Record<string, unknown>;
    };
    w.config = {
      ...w.config,
      authToken: "tok",
      jwt: () => Promise.resolve("jwt-1"),
      metadata: () => ({ page: location.pathname }),
    };
  });
  const w = widget(page);
  await openAndSend(page, "echo");
  // the mock echoes what it received as an unknown custom payload; read it from the request instead
  const [request] = await Promise.all([
    page.waitForRequest((r) => r.url().includes("/webhooks/rest/webhook")),
    openAndSend(page, "echo"),
  ]);
  expect(request.url()).toContain("token=tok");
  expect(request.headers().authorization).toBe("Bearer jwt-1");
  expect(request.postDataJSON().metadata).toEqual({ page: "/e2e/pages/es.html" });
  await expect(w.locator(".cw-bubble--user").last()).toHaveText("echo");
});

test("single script tag auto-initialises from data attributes", async ({ page }) => {
  await page.goto("/e2e/pages/iife.html");
  const w = widget(page);
  await expect(w).toHaveAttribute("position", "left");
  await expect(w.locator(".cw-header__title")).toHaveText("Tagged");
  const bg = await w.locator(".cw-launcher").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe("rgb(10, 125, 74)");
  expect(
    await page.evaluate(
      () =>
        typeof (window as unknown as { ChatbotWidget?: { init?: unknown } }).ChatbotWidget?.init,
    ),
  ).toBe("function");
  await openAndSend(page, "hello");
  await expect(w.locator(".cw-bubble--bot").first()).toContainText("Hello there");
});

test("restores the transcript after reload and mirrors it into a second tab", async ({
  page,
  context,
}) => {
  await page.goto("/e2e/pages/es.html?persist=true");
  const other = await context.newPage();
  await other.goto("/e2e/pages/es.html?persist=true");

  await openAndSend(page, "hello");
  await expect(widget(page).locator(".cw-bubble--bot").first()).toContainText("Hello there");
  // the second tab shows both rows without any request of its own
  await expect(widget(other).locator(".cw-bubble--user")).toHaveText(["hello"]);
  await expect(widget(other).locator(".cw-bubble--bot").first()).toContainText("Hello there");
  await expect(widget(other).locator(".cw-launcher__badge")).toHaveText("1");

  await openAndSend(page, "buttons");
  await expect(widget(other).locator(".cw-chip")).toHaveCount(2);

  await page.reload();
  const w = widget(page);
  await expect(w.locator(".cw-bubble--user")).toHaveText(["hello", "buttons"]);
  await expect(w.locator(".cw-chip")).toHaveCount(2);
  await expect(w.locator(".cw-bubble--bot strong").first()).toHaveText("there");
  expect(
    await page.evaluate(() =>
      (window as unknown as { events: Array<{ type: string }> }).events.map((e) => e.type),
    ),
  ).toContain("history-restored");

  // clearing in one tab clears the other
  await w.locator(".cw-launcher").click();
  await w.locator(".cw-action--clear").click();
  await expect(widget(other).locator(".cw-row")).toHaveCount(0);
  await other.close();
});

test("feedback buttons send the vote silently and show thanks", async ({ page }) => {
  await page.goto("/e2e/pages/es.html?feedback=true");
  const w = widget(page);
  await openAndSend(page, "hello");
  const up = w.locator(".cw-feedback__btn--up").first();
  await expect(up).toHaveAttribute("aria-label", "Helpful");
  const [request] = await Promise.all([
    page.waitForRequest(
      (r) =>
        r.url().includes("/webhooks/rest/webhook") && r.postData()?.includes("/feedback") === true,
    ),
    up.click(),
  ]);
  expect(request.postDataJSON().message).toBe('/feedback{"vote":"up"}');
  await expect(w.locator(".cw-feedback__thanks")).toHaveText("Thanks for your feedback");
  await expect(w.locator(".cw-bubble--bot").last()).toHaveText("Thanks for the feedback!");
  await expect(w.locator(".cw-bubble--user")).toHaveCount(1);
});

test("human handoff switches the header and announces the agent", async ({ page }) => {
  await page.goto("/e2e/pages/es.html?timestamps=true");
  const w = widget(page);
  await openAndSend(page, "handoff");
  await expect(w.locator(".cw-header__title")).toHaveText("Maria");
  await expect(w.locator(".cw-header__subtitle")).toHaveText("Live agent");
  await expect(w).toHaveAttribute("handoff", "active");
  await expect(w.locator(".cw-system").last()).toHaveText("You are now chatting with Maria");
  await expect(w.locator("time.cw-time").first()).toHaveText(/\d{1,2}:\d{2}/);
  await openAndSend(page, "bye");
  await expect(w.locator(".cw-header__title")).toHaveText("Ava");
  await expect(w.locator(".cw-system").last()).toHaveText("The conversation with Maria has ended");
});

test("locale pack and right-to-left layout", async ({ page }) => {
  await page.goto("/e2e/pages/es.html?locale=ar");
  const w = widget(page);
  await expect(w).toHaveAttribute("dir", "rtl");
  await w.locator(".cw-launcher").click();
  await expect(w.locator(".cw-input")).toHaveAttribute("placeholder", "اكتب رسالة…");
  const direction = await w.locator(".cw-panel").evaluate((el) => getComputedStyle(el).direction);
  expect(direction).toBe("rtl");
  // the bot bubble's flat corner follows the writing direction
  await openAndSend(page, "hello");
  const radius = await w
    .locator(".cw-bubble--bot")
    .first()
    .evaluate((el) => getComputedStyle(el).borderBottomRightRadius);
  expect(radius).toBe("4px");
});

test("proactive trigger shows a greeting and counts the reply as unread", async ({ page }) => {
  const triggers = JSON.stringify([
    { on: "delay", value: 300, action: "message", text: "Need help?" },
  ]);
  await page.goto(`/e2e/pages/es.html?triggers=${encodeURIComponent(triggers)}`);
  const w = widget(page);
  await expect(w.locator(".cw-greeting")).toBeVisible();
  await expect(w.locator(".cw-greeting__text")).toHaveText("Need help?");
  await expect(w.locator(".cw-launcher__badge")).toHaveText("1");
  await expect(w.locator(".cw-launcher")).toHaveAttribute("aria-label", "Open chat (1 unread)");
  await w.locator(".cw-greeting").click();
  await expect(w.locator(".cw-panel")).toBeVisible();
  await expect(w.locator(".cw-launcher__badge")).toBeHidden();
  await expect(w.locator(".cw-bubble--bot").first()).toHaveText("Need help?");
  // once per session: a reload must not fire it again
  await page.reload();
  await page.waitForTimeout(600);
  await expect(w.locator(".cw-greeting")).toBeHidden();
});

test.describe("Socket.IO transport", () => {
  test("handshakes, normalises channel payloads, and streams with echo de-duplication", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/e2e/pages/es.html?transport=socketio");
    const w = widget(page);
    await openAndSend(page, "hello");
    await expect(w.locator(".cw-bubble--bot").first()).toContainText("Hello there");
    await expect(w.locator(".cw-banner")).toBeHidden();

    // quick_replies → chips, image attachment → image
    await openAndSend(page, "buttons");
    await expect(w.locator(".cw-chip")).toHaveCount(2);
    await openAndSend(page, "image");
    await expect(w.locator(".cw-image")).toHaveCount(1);

    // stream_chunk/stream_end followed by the Rasa 3.18–3.20 duplicate bot_uttered
    await openAndSend(page, "stream");
    await expect(w.locator(".cw-bubble--bot").last()).toContainText("Anything else?");
    const texts = await w.locator(".cw-bubble--bot").allTextContents();
    expect(texts.filter((t) => t.includes("Streaming tokens one by one."))).toHaveLength(1);
    await expect(w.locator(".cw-chip")).toHaveText(["More"]);
    expect(errors).toEqual([]);
  });

  test("passes the JWT in the handshake auth and metadata on every message", async ({ page }) => {
    await page.goto("/e2e/pages/es.html?transport=socketio");
    const w = widget(page);
    const seen = page.waitForEvent("console", (m) => m.text().includes("Unknown custom payload"));
    await openAndSend(page, "echo");
    await seen;
    const events = await page.evaluate(() =>
      (
        window as unknown as {
          events: Array<{ type: string; messages?: Array<{ custom?: unknown }> }>;
        }
      ).events
        .filter((e) => e.type === "message-received")
        .map((e) => e.messages?.[0]?.custom),
    );
    expect(events.at(-1)).toEqual({
      payload: "__echo",
      auth: "jwt-socket",
      metadata: { page: "es" },
    });
    await expect(w.locator(".cw-bubble--user").last()).toHaveText("echo");
  });
});

test("loader + gateway: remote config, token session and forwarding under a strict CSP", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("/e2e/pages/loader.html");
  const w = widget(page);
  // remote config (botName, colour, German locale) arrives after the module loads
  await expect(w.locator(".cw-header__title")).toHaveText("Gateway Bot");
  const bg = await w.locator(".cw-launcher").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe("rgb(138, 43, 226)");
  await expect(w.locator(".cw-launcher")).toHaveAttribute("aria-label", "Chat öffnen");

  const [tokenRequest, webhookRequest] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/token?key=default")),
    page.waitForRequest((r) => r.url().includes(":8080/webhooks/rest/webhook")),
    openAndSend(page, "echo"),
  ]);
  expect(tokenRequest.method()).toBe("POST");
  expect(webhookRequest.headers().authorization).toMatch(/^Bearer [\w-]+\.[\w-]+$/);
  // the mock echoes what Rasa received: the gateway pinned the sender and added metadata
  const seen = await page.evaluate(
    () =>
      new Promise<unknown>((resolve) => {
        const check = () => {
          const events = (
            window as unknown as {
              events?: unknown;
            }
          ).events;
          void events;
          const el = document.querySelector("chatbot-widget") as unknown as {
            history: Array<{ role: string; message?: { custom?: Record<string, unknown> } }>;
            senderId: string;
          };
          const bot = el.history.find((e) => e.role === "bot");
          if (bot) resolve({ custom: bot.message?.custom, senderId: el.senderId });
          else setTimeout(check, 50);
        };
        check();
      }),
  );
  const { custom, senderId } = seen as {
    custom: { payload: string; auth: string | null; metadata: Record<string, unknown> };
    senderId: string;
  };
  expect(custom.payload).toBe("__echo");
  expect(custom.auth).toBeNull(); // the gateway does not forward the browser token to Rasa
  expect(custom.metadata).toMatchObject({ origin: "http://127.0.0.1:4173", tenant: "default" });
  expect(senderId).toMatch(/^[0-9a-f-]{36}$/);
  expect(webhookRequest.postDataJSON().sender).toBe(senderId);
  expect(errors).toEqual([]);
});

test("loader + gateway: file upload goes through the gateway and reaches the bot as a payload", async ({
  page,
}) => {
  await page.goto("/e2e/pages/loader.html");
  const w = widget(page);
  await expect(w.locator(".cw-header__title")).toHaveText("Gateway Bot");
  await w.locator(".cw-launcher").click();
  // the attach button appears once the remote config (which carries upload.url) is applied
  const attach = w.locator(".cw-attach");
  await expect(attach).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), attach.click()]);
  await chooser.setFiles({
    name: "receipt.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("total: 12.50"),
  });
  const chip = w.locator("a.cw-attachment--user");
  await expect(chip).toHaveAttribute(
    "href",
    /^http:\/\/127\.0\.0\.1:8080\/files\/default\/[0-9a-f-]{36}\/receipt\.txt$/,
  );
  await expect(chip).toContainText("receipt.txt");
  // the mock echoes the bot's input: an /upload payload carrying the served URL
  await expect(w.locator(".cw-bubble--bot").last()).toContainText(
    /echo: \/upload\{"url":"http:\/\/127\.0\.0\.1:8080\/files\/default\/[0-9a-f-]+\/receipt\.txt","name":"receipt\.txt","type":"text\/plain","size":12\}/,
  );
  // and the stored file is downloadable
  const href = await chip.getAttribute("href");
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(await res.text()).toBe("total: 12.50");
  expect(res.headers()["content-disposition"]).toMatch(/^attachment/);
});
