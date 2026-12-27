import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4173",
    headless: true,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : undefined,
  },
  webServer: [
    {
      command: "node e2e/mock-rasa.mjs",
      port: 5005,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node e2e/serve.mjs",
      port: 4173,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node examples/gateway/server.mjs",
      port: 8080,
      reuseExistingServer: !process.env.CI,
      env: {
        GATEWAY_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e",
        TENANTS_FILE: "e2e/tenants.json",
        RASA_URL: "http://127.0.0.1:5005",
        PUBLIC_URL: "http://127.0.0.1:8080",
        PORT: "8080",
        UPLOAD_DIR: "test-results/uploads",
      },
    },
  ],
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
