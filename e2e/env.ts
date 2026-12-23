/** Shared by the e2e API (start-api.ts) and the tests. */
export const E2E_DATABASE = "scheduleapp_e2e";
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? `postgres://postgres:postgres@localhost:5432/${E2E_DATABASE}`;
