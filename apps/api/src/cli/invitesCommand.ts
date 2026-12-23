import type { InviteRepository } from "../repositories/inviteRepository.js";

export const INVITES_USAGE = `Usage:
  invites create [--count N]   Create N invite codes (default 1, at most 100)
  invites list                 Show unused codes and how many there are`;

const MAX_COUNT = 100;

/**
 * The invites CLI, minus process and database setup, so tests can drive
 * it. Returns the exit code; writes everything through `out`.
 */
export async function runInvitesCommand(
  argv: string[],
  invites: InviteRepository,
  out: (line: string) => void
): Promise<number> {
  const [command, ...rest] = argv;

  if (command === "create") {
    let count = 1;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      const inline = arg.match(/^--count=(.*)$/);
      if (arg === "--count" || inline) {
        const value = inline ? inline[1]! : rest[++i];
        if (value === undefined || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > MAX_COUNT) {
          out(`--count must be a whole number from 1 to ${MAX_COUNT}.`);
          return 1;
        }
        count = Number(value);
      } else {
        out(`Unknown option: ${arg}\n\n${INVITES_USAGE}`);
        return 1;
      }
    }
    const created = await invites.create(count);
    out(`Created ${created.length} invite code${created.length === 1 ? "" : "s"}:`);
    out("");
    for (const { label, code } of created) out(`  ${label}  ${code}`);
    out("");
    out("Copy them now: only a hash of each code is stored, so they can't be shown again.");
    out("The label beside each code is not secret; `invites list` shows labels of unused codes.");
    return 0;
  }

  if (command === "list") {
    if (rest.length > 0) {
      out(`Unknown option: ${rest[0]}\n\n${INVITES_USAGE}`);
      return 1;
    }
    const unused = await invites.listUnused();
    out(`${unused.length} unused invite code${unused.length === 1 ? "" : "s"}.`);
    if (unused.length > 0) {
      out("");
      out("  label     created");
      for (const { label, createdAt } of unused) out(`  ${label}  ${createdAt}`);
    }
    out("");
    out(
      "A used code is deleted when its account is created, so it no longer appears here. " +
        "The live database records no link to the account (backups of the database files can; see docs/ARCHITECTURE.md)."
    );
    return 0;
  }

  out(INVITES_USAGE);
  return command === undefined || command === "help" || command === "--help" ? 0 : 1;
}
