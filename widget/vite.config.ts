import { defineConfig } from "vite";
import dts from "vite-plugin-dts";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

/**
 * Two outputs:
 *  - `vite build`            → ES module with code splitting; Chart.js and Socket.IO are
 *                              lazy chunks loaded only when a chart or socket transport is used.
 *  - `vite build --mode iife` → one self-contained classic script for a single <script> tag.
 */
export default defineConfig(({ mode }) => {
  const iife = mode === "iife";
  const loader = mode === "loader";
  return {
    define: {
      __WIDGET_VERSION__: JSON.stringify(pkg.version),
    },
    plugins:
      iife || loader
        ? []
        : [dts({ bundleTypes: true, tsconfigPath: "./tsconfig.json", include: ["src"] })],
    build: {
      target: "es2020",
      sourcemap: !loader,
      emptyOutDir: !iife && !loader,
      lib: loader
        ? {
            entry: "src/loader.ts",
            name: "ChatbotWidgetLoader",
            formats: ["iife"],
            fileName: () => "loader.js",
          }
        : {
            entry: "src/index.ts",
            name: "ChatbotWidget",
            formats: iife ? ["iife"] : ["es"],
            fileName: (format) => `chatbot-widget.${format}.js`,
          },
      rollupOptions: {
        output:
          iife || loader
            ? { inlineDynamicImports: true }
            : {
                chunkFileNames: "chunks/[name]-[hash].js",
                manualChunks(id) {
                  if (id.includes("chart.js")) return "chart";
                  if (id.includes("socket.io") || id.includes("engine.io")) return "socket";
                  const locale = /src\/locales\/packs\/(\w+)\.ts$/.exec(id);
                  if (locale && locale[1] !== "en") return `locale-${locale[1]}`;
                  return undefined;
                },
              },
      },
    },
    server: { port: 5173, strictPort: true },
  };
});
