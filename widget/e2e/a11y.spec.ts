import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * WCAG 2.2 AA gate. Runs axe-core against the page with the widget in its
 * three states (closed with greeting, open with every rich message type, modal)
 * and fails on any violation. axe analyses open shadow roots.
 */
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).include("chatbot-widget").analyze();
  const summary = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5),
  }));
  expect(summary, `axe violations (${label})`).toEqual([]);
}

async function send(page: Page, text: string) {
  const w = page.locator("chatbot-widget");
  await w.locator(".cw-input").fill(text);
  await w.locator(".cw-input").press("Enter");
}

test("has no WCAG 2.2 AA violations in any state", async ({ page }) => {
  await page.goto("/e2e/pages/es.html?greeting=true&feedback=true&timestamps=true");
  const w = page.locator("chatbot-widget");
  await expect(w.locator(".cw-greeting")).toBeVisible();
  await audit(page, "closed with greeting");

  await w.locator(".cw-launcher").click();
  for (const message of [
    "hello",
    "md",
    "buttons",
    "quick",
    "image",
    "pdf",
    "dropdown",
    "collapsible",
    "cards",
    "chart",
    "handoff",
    "error",
  ]) {
    await send(page, message);
    await expect(w.locator(".cw-typing")).toBeHidden();
  }
  await expect(w.locator(".cw-chart canvas")).toBeVisible();
  await expect(w.locator(".cw-chip--retry")).toBeVisible();
  await audit(page, "open with rich messages");

  await w.locator(".cw-chart__expand").click();
  await expect(w.locator(".cw-modal")).toBeVisible();
  await audit(page, "chart modal");
});

test("interactive targets meet the 24px minimum and focus is visible", async ({ page }) => {
  await page.goto("/e2e/pages/es.html?feedback=true");
  const w = page.locator("chatbot-widget");
  await w.locator(".cw-launcher").click();
  await send(page, "cards");
  await send(page, "hello");
  await expect(w.locator(".cw-feedback__btn--up")).toHaveCount(1);
  const small = await w.locator("button, a, select, summary, [role=button]").evaluateAll((nodes) =>
    nodes
      .map((n) => {
        const r = (n as HTMLElement).getBoundingClientRect();
        return { tag: (n as HTMLElement).className, w: r.width, h: r.height };
      })
      .filter((b) => b.w > 0 && b.h > 0 && (b.w < 24 || b.h < 24)),
  );
  expect(small).toEqual([]);

  await page.keyboard.press("Tab");
  const outline = await page.evaluate(() => {
    const root = document.querySelector("chatbot-widget")!.shadowRoot!;
    const active = root.activeElement as HTMLElement | null;
    if (!active) return null;
    const style = getComputedStyle(active);
    return { cls: active.className, outline: style.outlineStyle, shadow: style.boxShadow };
  });
  expect(outline).not.toBeNull();
  expect(outline!.outline !== "none" || outline!.shadow !== "none").toBe(true);
});
