#!/usr/bin/env node
/* eslint-disable no-console -- CLI output */
/**
 * Bundle-size budget: fails when a gzip size in dist/ exceeds its limit.
 * Raise a limit deliberately, in the same PR as the change that needs it.
 */
import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const BUDGET_KB = {
  "loader.js": 1,
  "chatbot-widget.es.js": 60,
  "chatbot-widget.iife.js": 145,
  "chunks/chart-*.js": 90,
  "chunks/socket-*.js": 22,
  "chunks/locale-*.js": 2,
};

const dist = new URL("../dist/", import.meta.url).pathname;
const files = [
  ...readdirSync(dist).filter((f) => f.endsWith(".js")),
  ...readdirSync(join(dist, "chunks")).map((f) => `chunks/${f}`),
].filter((f) => f.endsWith(".js"));

let failed = false;
for (const file of files) {
  const rule = Object.keys(BUDGET_KB).find((pattern) =>
    new RegExp(`^${pattern.replace(/[.]/g, "\\.").replace(/\*/g, ".*")}$`).test(file),
  );
  const kb = gzipSync(readFileSync(join(dist, file))).length / 1024;
  const limit = rule ? BUDGET_KB[rule] : null;
  const over = limit !== null && kb > limit;
  if (over) failed = true;
  const budget = limit !== null ? `(budget ${limit} kB)` : "(no budget)";
  console.log(`${over ? "FAIL" : " ok "} ${kb.toFixed(2).padStart(7)} kB gzip  ${file}  ${budget}`);
}
if (failed) {
  console.error("\nBundle size budget exceeded.");
  process.exit(1);
}
