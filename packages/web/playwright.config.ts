import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  use: {
    browserName: "webkit",
    baseURL: "http://127.0.0.1:4178",
    viewport: { width: 1400, height: 900 },
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 4178 --strictPort",
    url: "http://127.0.0.1:4178",
    reuseExistingServer: false,
  },
});
