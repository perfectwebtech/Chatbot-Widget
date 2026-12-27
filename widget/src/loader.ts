/**
 * Tiny loader (≈ 1 kB) for versioned CDN deployments.
 *
 *   <script src="https://cdn.example.com/widget/v2/loader.js"
 *           data-widget-key="acme-www"
 *           data-config-url="https://chat-gateway.example.com/config/{key}"
 *           data-token-url="https://chat-gateway.example.com/token"
 *           async></script>
 *
 * It creates a `<chatbot-widget>` element carrying every `data-*` attribute of the
 * script tag, then loads the real module next to itself (`chatbot-widget.es.js`, or
 * `data-src`). The element upgrades and configures itself when the module defines it,
 * so the page needs no inline JavaScript and works under a strict CSP.
 *
 * Pin a version in the URL path (`/widget/v2.0.0/loader.js`) and let the module file
 * carry a long cache lifetime; the loader itself can stay short-lived.
 */
declare class TrustedScriptURL {
  toString(): string;
}

(() => {
  const script = document.currentScript as HTMLScriptElement | null;
  if (!script || !document.createElement) return;
  const data = script.dataset;
  const base = data.base ?? new URL(".", script.src).href;
  const src = data.src ?? `${base}chatbot-widget.es.js`;

  const element = document.createElement("chatbot-widget");
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || key === "base" || key === "src" || key === "integrity") continue;
    element.dataset[key] = value;
  }

  const mount = () => {
    if (!document.querySelector("chatbot-widget")) document.body.appendChild(element);
  };
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount, { once: true });

  if (!document.querySelector(`script[data-chatbot-widget-module]`)) {
    const module = document.createElement("script");
    module.type = "module";
    // Under `require-trusted-types-for 'script'` a script URL must come from a policy;
    // allow it with `trusted-types chatbot-widget-loader` in the CSP.
    let scriptUrl: string | TrustedScriptURL = src;
    const trustedTypes = (
      window as unknown as {
        trustedTypes?: {
          createPolicy(
            name: string,
            rules: { createScriptURL: (input: string) => string },
          ): { createScriptURL(input: string): TrustedScriptURL };
        };
      }
    ).trustedTypes;
    if (trustedTypes?.createPolicy) {
      try {
        scriptUrl = trustedTypes
          .createPolicy("chatbot-widget-loader", { createScriptURL: (input) => input })
          .createScriptURL(src);
      } catch {
        // policy name not allowed: fall back to a plain string (CSP will report it)
      }
    }
    module.src = scriptUrl as string;
    module.crossOrigin = "anonymous";
    module.dataset.chatbotWidgetModule = "";
    // the module must not auto-init a second widget from its own (absent) data-server-url
    module.dataset.autoInit = "false";
    if (data.integrity) module.integrity = data.integrity;
    if (script.nonce) module.nonce = script.nonce;
    document.head.appendChild(module);
  }
})();
