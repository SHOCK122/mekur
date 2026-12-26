/**
 * The end-to-end tests' own API, started by playwright.config.ts.
 *
 * Two instances of the real app, in one process, on one database:
 *   :3100  REGISTRATION_MODE=open    (what the web dev server proxies to)
 *   :3101  REGISTRATION_MODE=invite  (the invite journey reroutes to it)
 *
 * The database is `scheduleapp_e2e`, created if missing and migrated on
 * start. It refuses any other database name or port, so it can never touch
 * the dev (`scheduleapp`, :3000) or test (`scheduleapp_test`) setups.
 */
import pg from "pg";
import { buildApp } from "../apps/api/src/app.js";
import { createPool } from "../apps/api/src/db/pool.js";
import { runMigrations } from "../apps/api/src/db/migrate.js";
import { E2E_DATABASE, E2E_DATABASE_URL } from "./env.js";

const OPEN_PORT = 3100;
const INVITE_PORT = 3101;

// The dev-only VAPID pair from apps/api/src/config.ts. Push isn't exercised
// end to end; the app just needs a valid pair to start.
const VAPID_PUBLIC =
  "BAHQnCgvhlb0-G5wOocrFTe7zK7ewUJ7AR7ZCYGA2rfaGlueYTazRM-fTiZUrkJUlM2SmKbdUALS1FzUnSiFbUI";
const VAPID_PRIVATE = "qUFTF3lXxouxuo_n0kPvwpMn2Ehl3W51M8Aw3vap5QQ";

async function ensureDatabase(url: URL) {
  const name = url.pathname.replace(/^\//, "");
  if (name !== E2E_DATABASE) {
    throw new Error(`e2e: refusing database "${name}"; only "${E2E_DATABASE}" is allowed.`);
  }
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    // The name is the constant checked above, so quoting it is safe.
    if (rowCount === 0) await client.query(`CREATE DATABASE "${E2E_DATABASE}"`);
  } finally {
    await client.end();
  }
}

async function main() {
  await ensureDatabase(new URL(E2E_DATABASE_URL));
  const db = createPool(E2E_DATABASE_URL);
  await runMigrations(db);

  const common = {
    db,
    jwtSecret: "e2e-only-secret-not-for-real-use",
    vapidPublicKey: VAPID_PUBLIC,
    vapidPrivateKey: VAPID_PRIVATE,
    vapidSubject: "mailto:e2e@example.com",
    trustProxy: false as const,
    // Every test registers its own users from one address, faster than the
    // real limits allow, as in apps/api/test/testHelpers.ts.
    rateLimitMax: 100_000,
    authRateLimitMax: 100_000,
  };
  const open = buildApp({ ...common, registrationMode: "open" });
  const invite = buildApp({ ...common, registrationMode: "invite" });
  await open.listen({ port: OPEN_PORT, host: "127.0.0.1" });
  await invite.listen({ port: INVITE_PORT, host: "127.0.0.1" });
  // eslint-disable-next-line no-console
  console.log(`e2e API: open on :${OPEN_PORT}, invite on :${INVITE_PORT}, database ${E2E_DATABASE}`);

  const stop = async () => {
    await Promise.allSettled([open.close(), invite.close()]);
    await db.end();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
