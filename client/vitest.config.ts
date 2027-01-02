import { defineConfig } from "vitest/config";
import { replayPagePlugin } from "./replayPage.ts";

export default defineConfig({
  plugins: [replayPagePlugin()],
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    testTimeout: 10000,
  },
});
