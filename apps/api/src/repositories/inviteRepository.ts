import type { Database } from "../db/pool.js";
import { generateInviteCode, generateInviteLabel, hashInviteCode } from "../lib/inviteCode.js";

export interface CreatedInvite {
  label: string;
  /** The code itself. Only its hash is stored, so this is the one time it
   * exists anywhere outside the person it is given to. */
  code: string;
}

export interface UnusedInvite {
  label: string;
  createdAt: string;
}

/**
 * Invite codes. There is deliberately no "mark used" or "find by account"
 * here: a code is deleted by the transaction that registers an account
 * with it (userRepository.create), and nothing links the two.
 */
export function createInviteRepository(db: Database) {
  return {
    async create(count: number): Promise<CreatedInvite[]> {
      const created: CreatedInvite[] = [];
      for (let i = 0; i < count; i++) {
        const code = generateInviteCode();
        const label = generateInviteLabel();
        await db.query(`INSERT INTO invite_codes (code_hash, label) VALUES ($1, $2)`, [
          hashInviteCode(code),
          label,
        ]);
        created.push({ label, code });
      }
      return created;
    },

    /** Unused codes, oldest first. Used codes no longer exist. */
    async listUnused(): Promise<UnusedInvite[]> {
      const result = await db.query<{ label: string; created_at: Date }>(
        `SELECT label, created_at FROM invite_codes ORDER BY created_at, label`
      );
      return result.rows.map((row) => ({ label: row.label, createdAt: row.created_at.toISOString() }));
    },
  };
}

export type InviteRepository = ReturnType<typeof createInviteRepository>;
