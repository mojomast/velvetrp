import { defineConfig } from "@playwright/test";

/**
 * Pictures of the play screen on a desktop and a phone, light and dark, for people to look at. Not a test of
 * behaviour: the ordinary e2e run covers that. Needs `npm run build` first.
 */
export default defineConfig({
  testDir: "./e2e/tests",
  testMatch: "**/*.looks.ts",
  fullyParallel: false,
  workers: 1,
  reporter: "line",
  use: { trace: "retain-on-failure" },
  webServer: [
    {
      command: "node e2e/support/fake-provider.mjs",
      url: "http://127.0.0.1:18788/health",
      reuseExistingServer: false,
    },
  ],
});
