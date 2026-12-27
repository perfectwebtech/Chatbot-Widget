import { describe, expect, it } from "vitest";
import { DEFAULT_MESSAGES, resolveConfig, resolveDir } from "../src/config";
import { format, isRtlLocale, LOCALES, messagesForLocale } from "../src/locales";

describe("locales", () => {
  it("every pack defines every key", () => {
    const keys = Object.keys(DEFAULT_MESSAGES).sort();
    for (const [name, pack] of Object.entries(LOCALES)) {
      expect(Object.keys(pack).sort(), name).toEqual(keys);
      for (const value of Object.values(pack)) expect(value, name).not.toBe("");
    }
  });

  it("matches on the primary language subtag and falls back to English", () => {
    expect(messagesForLocale("de-AT").send).toBe(LOCALES.de!.send);
    expect(messagesForLocale("pt_BR").send).toBe(LOCALES.pt!.send);
    expect(messagesForLocale("xx")).toBe(LOCALES.en);
    expect(messagesForLocale(undefined)).toBe(LOCALES.en);
  });

  it("detects right-to-left languages", () => {
    expect(isRtlLocale("ar-EG")).toBe(true);
    expect(isRtlLocale("he")).toBe(true);
    expect(isRtlLocale("en")).toBe(false);
    expect(resolveDir({ dir: "auto", locale: "fa" })).toBe("rtl");
    expect(resolveDir({ dir: "ltr", locale: "fa" })).toBe("ltr");
    expect(resolveDir({ dir: "rtl", locale: "en" })).toBe("rtl");
  });

  it("formats placeholders and leaves unknown ones alone", () => {
    expect(format("{count} unread, {x}", { count: 3 })).toBe("3 unread, {x}");
  });

  it("resolveConfig layers locale pack under explicit messages", () => {
    const config = resolveConfig({ locale: "es", messages: { send: "Go" } });
    expect(config.messages.send).toBe("Go");
    expect(config.messages.open).toBe(LOCALES.es!.open);
    expect(config.locale).toBe("es");
  });

  it("resolveConfig defaults the locale from <html lang>", () => {
    document.documentElement.lang = "fr-CA";
    const config = resolveConfig();
    expect(config.locale).toBe("fr-CA");
    expect(config.messages.send).toBe(LOCALES.fr!.send);
    document.documentElement.lang = "";
  });

  it("history persistence requires session persistence", () => {
    expect(resolveConfig({ persistSession: false }).persistHistory).toBe(false);
    expect(resolveConfig({ feedback: { enabled: true } }).feedback).toEqual({
      enabled: true,
      send: true,
      intent: "feedback",
    });
  });
});
