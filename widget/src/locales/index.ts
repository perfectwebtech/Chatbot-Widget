import type { WidgetMessages } from "../config";
import en from "./packs/en";

/**
 * UI string packs. English ships in the core bundle; every other pack is a
 * lazy chunk fetched the first time its locale is requested (`loadLocale`).
 * Register your own with `registerLocale("nl", { … })`.
 */
export const LOCALES: Record<string, WidgetMessages> = { en };

const loaders = import.meta.glob<{ default: WidgetMessages }>("./packs/*.ts");

/** Language codes that have a built-in pack. */
export const AVAILABLE_LOCALES: readonly string[] = Object.keys(loaders)
  .map((path) => path.replace(/^.*\/(\w+)\.ts$/, "$1"))
  .sort();

const RTL_LANGUAGES = new Set(["ar", "he", "fa", "ur", "ps", "sd", "ug", "yi", "dv"]);

/** Primary language subtag, lower-cased: `"de-AT"` → `"de"`. */
export function primaryLanguage(locale: string | undefined): string {
  return (locale ?? "").split(/[-_]/)[0]?.toLowerCase() ?? "";
}

/** Add or replace a pack. Missing keys fall back to English. */
export function registerLocale(code: string, pack: Partial<WidgetMessages>): void {
  LOCALES[primaryLanguage(code)] = { ...en, ...pack };
}

/** True when the pack for this locale is already in memory. */
export function hasLocale(locale: string | undefined): boolean {
  return primaryLanguage(locale) in LOCALES;
}

/** True when a built-in pack exists for this locale, loaded or not. */
export function canLoadLocale(locale: string | undefined): boolean {
  return hasLocale(locale) || `./packs/${primaryLanguage(locale)}.ts` in loaders;
}

/**
 * Load the built-in pack for a locale. Resolves to `null` when there is none
 * (callers then keep English). Safe to call repeatedly.
 */
export async function loadLocale(locale: string | undefined): Promise<WidgetMessages | null> {
  const lang = primaryLanguage(locale);
  if (LOCALES[lang]) return LOCALES[lang];
  const loader = loaders[`./packs/${lang}.ts`];
  if (!loader) return null;
  const pack = (await loader()).default;
  LOCALES[lang] = pack;
  return pack;
}

/** The pack for a locale if loaded, otherwise English (sync). */
export function messagesForLocale(locale: string | undefined): WidgetMessages {
  return LOCALES[primaryLanguage(locale)] ?? en;
}

export function isRtlLocale(locale: string | undefined): boolean {
  return RTL_LANGUAGES.has(primaryLanguage(locale));
}

/** Replace `{name}` placeholders. */
export function format(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}
