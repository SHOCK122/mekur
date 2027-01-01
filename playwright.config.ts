import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests: `npm run e2e` (see README).
 *
 * Starts its own API (:3100, plus an invite-mode instance on :3101) on the
 * `scheduleapp_e2e` database, and its own web dev server on :5273 proxying
 * to it. Never the dev ports (3000/5173) or the dev and test databases.
 */
const WEB_PORT = 5273;

export default defineConfig({
  testDir: "./e2e",
  // The journeys share two users and run in order, in one browser.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Real scrypt runs in the browser (about 1-2s per sign-in), so allow for it.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // Never the servers of another run, such as an agent's in another worktree:
  // when that ends, it stops them, and every test here would fail.
  webServer: [
    {
      command: "npx tsx e2e/start-api.ts",
      url: "http://127.0.0.1:3100/health",
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "pipe",
    },
    {
      command: `npm run dev --workspace=@schedule-app/web -- --port ${WEB_PORT} --strictPort`,
      url: `http://127.0.0.1:${WEB_PORT}`,
      env: { API_PROXY_TARGET: "http://127.0.0.1:3100" },
      reuseExistingServer: false,
      timeout: 60_000,
      // Vite removes its lock file when it is stopped, but not when it is
      // killed, which is Playwright's default. In the dev container, a lock
      // left behind makes the next run refuse to start.
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
  ],
});
