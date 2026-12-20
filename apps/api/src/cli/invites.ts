/**
 * Creates and lists invite codes for REGISTRATION_MODE=invite.
 *
 *   node apps/api/dist/cli/invites.js create --count 5
 *   node apps/api/dist/cli/invites.js list
 *
 * Compiled into the production API image, so on a Docker deployment:
 *   docker compose exec api node apps/api/dist/cli/invites.js create --count 5
 *
 * Reads only DATABASE_URL (not the rest of the server config), and applies
 * any pending migrations first so it works even before the API has run.
 */
import { createPool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";
import { createInviteRepository } from "../repositories/inviteRepository.js";
import { runInvitesCommand } from "./invitesCommand.js";

async function main() {
  const db = createPool(
    process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/scheduleapp"
  );
  try {
    await runMigrations(db);
    // eslint-disable-next-line no-console
    const print = (line: string) => console.log(line);
    const code = await runInvitesCommand(process.argv.slice(2), createInviteRepository(db), print);
    process.exitCode = code;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
