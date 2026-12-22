import type pg from "pg";
import type { Database } from "../db/pool.js";

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  publicKey: string;
  authSalt: string;
  authHash: string;
  createdAt: string;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  public_key: string;
  auth_salt: string;
  auth_hash: string;
  created_at: Date;
}

function toUserRecord(row: UserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    publicKey: row.public_key,
    authSalt: row.auth_salt,
    authHash: row.auth_hash,
    createdAt: row.created_at.toISOString(),
  };
}

export class UsernameTakenError extends Error {
  constructor(username: string) {
    super(`Username already taken: ${username}`);
    this.name = "UsernameTakenError";
  }
}

export interface CreateUserInput {
  username: string;
  displayName: string;
  publicKey: string;
  authSalt: string;
  authHash: string;
}

export class InvalidInviteCodeError extends Error {
  constructor() {
    super("Invalid invite code");
    this.name = "InvalidInviteCodeError";
  }
}

type Queryable = Pick<pg.PoolClient, "query">;

async function insertUser(q: Queryable, input: CreateUserInput): Promise<UserRecord> {
  try {
    const result = await q.query<UserRow>(
      `INSERT INTO users (username, display_name, public_key, auth_salt, auth_hash)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, username, display_name, public_key, auth_salt, auth_hash, created_at`,
      [input.username, input.displayName, input.publicKey, input.authSalt, input.authHash]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Insert returned no row");
    return toUserRecord(row);
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as { code?: string }).code === "23505") {
      throw new UsernameTakenError(input.username);
    }
    throw err;
  }
}

export function createUserRepository(db: Database) {
  return {
    /**
     * Creates an account. With `inviteCodeHash`, the matching invite code
     * is deleted in the same transaction: two sign-ups racing on one code
     * can't both succeed (the second DELETE waits for the first to commit,
     * then finds nothing), and a sign-up that fails afterwards -- say, a
     * taken username -- rolls back and leaves the code usable.
     *
     * The code is deleted, not marked used, and nothing records which
     * account used it; see migration 008 for why a flag would link them.
     */
    async create(input: CreateUserInput, opts: { inviteCodeHash?: string } = {}): Promise<UserRecord> {
      if (opts.inviteCodeHash === undefined) return insertUser(db, input);
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        const used = await client.query(`DELETE FROM invite_codes WHERE code_hash = $1`, [
          opts.inviteCodeHash,
        ]);
        if ((used.rowCount ?? 0) === 0) throw new InvalidInviteCodeError();
        const user = await insertUser(client, input);
        await client.query("COMMIT");
        return user;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },

    async findByUsername(username: string): Promise<UserRecord | null> {
      const result = await db.query<UserRow>(
        `SELECT id, username, display_name, public_key, auth_salt, auth_hash, created_at
         FROM users WHERE username = $1`,
        [username]
      );
      const row = result.rows[0];
      return row ? toUserRecord(row) : null;
    },

    /** Replaces a user's stored public key. Only ever called from login,
     * after the password has been proven -- see authRoutes. */
    async updatePublicKey(id: string, publicKey: string): Promise<boolean> {
      const result = await db.query(`UPDATE users SET public_key = $2 WHERE id = $1`, [
        id,
        publicKey,
      ]);
      return (result.rowCount ?? 0) > 0;
    },

    async findById(id: string): Promise<UserRecord | null> {
      const result = await db.query<UserRow>(
        `SELECT id, username, display_name, public_key, auth_salt, auth_hash, created_at
         FROM users WHERE id = $1`,
        [id]
      );
      const row = result.rows[0];
      return row ? toUserRecord(row) : null;
    },
  };
}

export type UserRepository = ReturnType<typeof createUserRepository>;
