import DOMPurify, { type Config as PurifyConfig } from "dompurify";
import { marked } from "marked";

marked.setOptions({ gfm: true, breaks: true });

/** True for http(s) URLs only. Blocks `javascript:`, `data:`, `vbscript:` etc. */
export function isSafeUrl(url: unknown): boolean {
  if (typeof url !== "string" || url.trim() === "") return false;
  try {
    const parsed = new URL(
      url,
      typeof location !== "undefined" ? location.href : "http://localhost/",
    );
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

let purify: typeof DOMPurify | null = null;

/**
 * A DOMPurify instance bound to the current window. Created on first use so it
 * sees the page's Trusted Types factory (DOMPurify reads `window.trustedTypes`
 * when the instance is created).
 */
function getPurify(): typeof DOMPurify {
  if (purify) return purify;
  purify = DOMPurify(window);
  purify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      const href = node.getAttribute("href");
      if (href && !isSafeUrl(href) && !href.startsWith("#")) node.removeAttribute("href");
      if (node.hasAttribute("href")) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    }
    if (node.tagName === "IMG" && !isSafeUrl(node.getAttribute("src"))) {
      node.remove();
    }
  });
  return purify;
}

const SANITIZE_OPTIONS: PurifyConfig = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: [
    "style",
    "iframe",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "object",
    "embed",
    "svg",
    "math",
    "video",
    "audio",
    "link",
    "meta",
  ],
  FORBID_ATTR: ["style", "formaction", "xlink:href"],
  ADD_ATTR: ["target"],
};

interface TrustedTypesWindow {
  trustedTypes?: { createPolicy?: unknown };
}

/** True when the page enforces Trusted Types; DOMPurify then returns `TrustedHTML`. */
function trustedTypesAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as TrustedTypesWindow).trustedTypes?.createPolicy === "function"
  );
}

/**
 * Sanitise an HTML string for insertion with innerHTML.
 *
 * Under a `require-trusted-types-for 'script'` CSP the result is a `TrustedHTML`
 * object from DOMPurify's own policy (allow it with `trusted-types dompurify`);
 * otherwise a plain string. Both can be assigned to `innerHTML`.
 */
export function sanitizeHtml(html: string): string {
  const clean = getPurify().sanitize(html ?? "", {
    ...SANITIZE_OPTIONS,
    RETURN_TRUSTED_TYPE: trustedTypesAvailable(),
  });
  // A TrustedHTML object is kept as is (innerHTML accepts it); otherwise this is a string.
  return clean as unknown as string;
}

/** Convert Markdown (GFM) to sanitised HTML. */
export function markdownToSafeHtml(markdown: string): string {
  const html = marked.parse(markdown ?? "", { async: false }) as string;
  return sanitizeHtml(html);
}

/** Create an element with sanitised Markdown content. */
export function markdownNode(
  markdown: string,
  tag: keyof HTMLElementTagNameMap = "div",
): HTMLElement {
  const node = document.createElement(tag);
  node.innerHTML = markdownToSafeHtml(markdown);
  return node;
}
