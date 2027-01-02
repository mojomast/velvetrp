import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { replayPagePlugin } from "./replayPage.ts";

// Optional comma-separated extra hostnames for reverse-proxy or tailnet access.
const allowedHosts = (process.env.VELVET_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);

export default defineConfig({
  plugins: [react(), replayPagePlugin()],
  // The map imports Pixi lazily. Unless it is named here, the dev server bundles it only when the first map opens, and
  // then reloads the page under whoever opened it.
  optimizeDeps: { include: ["pixi.js", "pixi.js/filters"] },
  server: {
    port: 5173,
    ...(allowedHosts.length ? { allowedHosts } : {}),
    proxy: {
      "/api": {
        target: process.env.VELVET_API_URL ?? "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
});
