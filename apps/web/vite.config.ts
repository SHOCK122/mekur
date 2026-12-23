/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  server: {
    // Without this, Vite binds only to IPv6 ::1 in the dev container, which
    // breaks VS Code port forwarding.
    host: "127.0.0.1",
    proxy: {
      "/api": {
        // API_PROXY_TARGET lets another API stand in for the dev one, e.g.
        // the end-to-end tests' API on :3100. Not a VITE_ variable, so it
        // never reaches the browser bundle.
        target: process.env.API_PROXY_TARGET ?? "http://localhost:3000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
  plugins: [
    react(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: ".",
      filename: "sw.ts",
      registerType: "autoUpdate",
      injectManifest: {
        // Same glob scope as the previous generateSW config -- precache
        // the app shell for offline/flaky-connection use.
        globPatterns: ["**/*.{js,css,html,svg,png,ico}"],
      },
      manifest: {
        name: "Schedule App",
        short_name: "Schedule",
        description:
          "Open-source, end-to-end encrypted scheduling application",
        theme_color: "#1d4ed8",
        background_color: "#ffffff",
        display: "standalone",
        start_url: "/",
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
        ],
      },
    }),
  ],
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    globals: true,
  },
});
