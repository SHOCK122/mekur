import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { generateKeyPair, randomBytes, sha256Base64, toBase64 } from "@schedule-app/crypto";
import type { Database } from "../src/db/pool.js";
import { parseRegistrationMode, type RegistrationMode } from "../src/config.js";
import { createInviteRepository } from "../src/repositories/inviteRepository.js";
import { runInvitesCommand } from "../src/cli/invitesCommand.js";
import { generateInviteCode, hashInviteCode, normalizeInviteCode } from "../src/lib/inviteCode.js";
import { setupTestApp, truncateAll } from "./testHelpers.js";

function registration(username: string, inviteCode?: string) {
  return {
    username,
    displayName: username,
    publicKey: generateKeyPair().publicKey,
    authKey: toBase64(randomBytes(32)),
    authSalt: toBase64(randomBytes(16)),
    ...(inviteCode === undefined ? {} : { inviteCode }),
  };
}

function withMode(mode: RegistrationMode, body: (ctx: () => { app: FastifyInstance; db: Database }) => void) {
  describe(`REGISTRATION_MODE=${mode}`, () => {
    let app: FastifyInstance;
    let db: Database;
    beforeAll(async () => {
      ({ app, db } = await setupTestApp({ registrationMode: mode }));
    });
    beforeEach(async () => {
      await truncateAll(db);
    });
    afterAll(async () => {
      await app.close();
      await db.end();
    });
    body(() => ({ app, db }));
  });
}

async function createCode(db: Database): Promise<string> {
  const [created] = await createInviteRepository(db).create(1);
  return created!.code;
}

async function unusedCount(db: Database): Promise<number> {
  return (await createInviteRepository(db).listUnused()).length;
}

withMode("open", (ctx) => {
  it("reports the mode", async () => {
    const response = await ctx().app.inject({ method: "GET", url: "/registration" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ mode: "open" });
  });

  it("registers without a code, as before", async () => {
    const response = await ctx().app.inject({ method: "POST", url: "/users", payload: registration("alice") });
    expect(response.statusCode).toBe(201);
  });

  it("ignores a code it doesn't need, and doesn't use one up", async () => {
    const code = await createCode(ctx().db);
    const response = await ctx().app.inject({
      method: "POST",
      url: "/users",
      payload: registration("alice", code),
    });
    expect(response.statusCode).toBe(201);
    expect(await unusedCount(ctx().db)).toBe(1);
  });
});

withMode("invite", (ctx) => {
  const register = (username: string, inviteCode?: string) =>
    ctx().app.inject({ method: "POST", url: "/users", payload: registration(username, inviteCode) });

  it("reports the mode", async () => {
    const response = await ctx().app.inject({ method: "GET", url: "/registration" });
    expect(response.json()).toEqual({ mode: "invite" });
  });

  it("rejects a missing code", async () => {
    expect((await register("alice")).statusCode).toBe(403);
    expect((await register("alice", "  ")).statusCode).toBe(403);
  });

  it("rejects an invalid code", async () => {
    await createCode(ctx().db);
    const response = await register("alice", generateInviteCode());
    expect(response.statusCode).toBe(403);
    expect(await unusedCount(ctx().db)).toBe(1);
  });

  it("accepts a valid code once, then rejects it", async () => {
    const code = await createCode(ctx().db);
    const first = await register("alice", code);
    expect(first.statusCode).toBe(201);
    expect(first.json().user.username).toBe("alice");
    expect(await unusedCount(ctx().db)).toBe(0);

    expect((await register("bob", code)).statusCode).toBe(403);
    const users = await ctx().db.query("SELECT username FROM users");
    expect(users.rows.map((r) => r.username)).toEqual(["alice"]);
  });

  it("accepts a code typed in lower case without dashes", async () => {
    const code = await createCode(ctx().db);
    const typed = code.replace(/-/g, "").toLowerCase();
    expect((await register("alice", typed)).statusCode).toBe(201);
  });

  it("doesn't use up the code when registration fails for another reason", async () => {
    const taken = await createCode(ctx().db);
    expect((await register("alice", taken)).statusCode).toBe(201);

    const code = await createCode(ctx().db);
    expect((await register("alice", code)).statusCode).toBe(409);
    expect(await unusedCount(ctx().db)).toBe(1);
    expect((await register("bob", code)).statusCode).toBe(201);
  });

  it("lets only one of two racing sign-ups use a code", async () => {
    for (let round = 0; round < 5; round++) {
      await truncateAll(ctx().db);
      const code = await createCode(ctx().db);
      const results = await Promise.all([
        register(`racer-a${round}`, code),
        register(`racer-b${round}`, code),
        register(`racer-c${round}`, code),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 403, 403]);
      const users = await ctx().db.query("SELECT count(*)::int AS n FROM users");
      expect(users.rows[0].n).toBe(1);
    }
  });

  it("keeps nothing that links a code to the account that used it", async () => {
    // The table has no column for an account or a use time.
    const columns = await ctx().db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'invite_codes' ORDER BY column_name`
    );
    expect(columns.rows.map((r) => r.column_name)).toEqual(["code_hash", "created_at", "label"]);

    // A row written in the same transaction as the account would share its
    // transaction id (xmin). The used code is deleted, so no remaining code
    // does, while the other codes stay.
    await createCode(ctx().db);
    const code = await createCode(ctx().db);
    const response = await register("alice", code);
    expect(response.statusCode).toBe(201);
    const linked = await ctx().db.query(
      `SELECT count(*)::int AS n FROM invite_codes
       WHERE xmin = (SELECT xmin FROM users WHERE id = $1)`,
      [response.json().user.id]
    );
    expect(linked.rows[0].n).toBe(0);
    expect(await unusedCount(ctx().db)).toBe(1);
    const stored = await ctx().db.query("SELECT code_hash FROM invite_codes");
    expect(stored.rows.some((r) => r.code_hash === hashInviteCode(code))).toBe(false);
  });
});

withMode("closed", (ctx) => {
  it("reports the mode", async () => {
    const response = await ctx().app.inject({ method: "GET", url: "/registration" });
    expect(response.json()).toEqual({ mode: "closed" });
  });

  it("rejects every registration, even with a valid code", async () => {
    const code = await createCode(ctx().db);
    for (const payload of [registration("alice"), registration("bob", code)]) {
      const response = await ctx().app.inject({ method: "POST", url: "/users", payload });
      expect(response.statusCode).toBe(403);
    }
    const users = await ctx().db.query("SELECT count(*)::int AS n FROM users");
    expect(users.rows[0].n).toBe(0);
    expect(await unusedCount(ctx().db)).toBe(1);
  });

  it("still lets existing accounts sign in", async () => {
    // Registered while the server was open; closing sign-ups mustn't lock them out.
    const body = registration("alice");
    await ctx().db.query(
      `INSERT INTO users (username, display_name, public_key, auth_salt, auth_hash)
       VALUES ($1, $1, $2, $3, $4)`,
      [body.username, body.publicKey, body.authSalt, sha256Base64(body.authKey)]
    );
    const response = await ctx().app.inject({
      method: "POST",
      url: "/sessions",
      payload: { username: "alice", authKey: body.authKey },
    });
    expect(response.statusCode).toBe(200);
  });
});

describe("parseRegistrationMode", () => {
  it("defaults to open so existing setups don't change", () => {
    expect(parseRegistrationMode(undefined)).toBe("open");
    expect(parseRegistrationMode("")).toBe("open");
  });

  it("accepts the three modes, in any case", () => {
    expect(parseRegistrationMode("open")).toBe("open");
    expect(parseRegistrationMode(" Invite ")).toBe("invite");
    expect(parseRegistrationMode("CLOSED")).toBe("closed");
  });

  it("refuses to start on an unknown value rather than falling back to open", () => {
    expect(() => parseRegistrationMode("invites")).toThrow(/REGISTRATION_MODE/);
  });
});

describe("invite codes", () => {
  it("are 20 characters of base32 (100 bits), grouped for reading", () => {
    const code = generateInviteCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
    const many = new Set(Array.from({ length: 2000 }, generateInviteCode));
    expect(many.size).toBe(2000);
  });

  it("normalize case, separators and look-alike letters", () => {
    expect(normalizeInviteCode("abcd-efgh ")).toBe("ABCDEFGH");
    expect(normalizeInviteCode("o0-il")).toBe("0011");
    expect(hashInviteCode("ab-cd")).toBe(hashInviteCode("ABCD"));
  });
});

describe("invites CLI", () => {
  let db: Database;
  let app: FastifyInstance;
  beforeAll(async () => {
    ({ app, db } = await setupTestApp({ registrationMode: "invite" }));
  });
  beforeEach(async () => {
    await truncateAll(db);
  });
  afterAll(async () => {
    await app.close();
    await db.end();
  });

  async function run(...argv: string[]) {
    const lines: string[] = [];
    const exitCode = await runInvitesCommand(argv, createInviteRepository(db), (line) => lines.push(line));
    return { exitCode, output: lines.join("\n") };
  }

  it("creates codes, prints each once, and stores only hashes", async () => {
    const { exitCode, output } = await run("create", "--count", "3");
    expect(exitCode).toBe(0);
    const codes = output.match(/[0-9A-Z]{4}(-[0-9A-Z]{4}){4}/g) ?? [];
    expect(codes).toHaveLength(3);
    expect(output).toMatch(/can't be shown again/);

    const stored = await db.query<{ code_hash: string }>("SELECT code_hash FROM invite_codes");
    expect(stored.rows.map((r) => r.code_hash).sort()).toEqual(codes.map(hashInviteCode).sort());
    expect(JSON.stringify(stored.rows)).not.toContain(codes[0]!);
  });

  it("accepts --count=N and defaults to one code", async () => {
    expect((await run("create", "--count=2")).exitCode).toBe(0);
    expect((await run("create")).exitCode).toBe(0);
    expect((await createInviteRepository(db).listUnused()).length).toBe(3);
  });

  it("rejects a bad count", async () => {
    for (const bad of ["0", "-1", "abc", "101", "1.5"]) {
      expect((await run("create", "--count", bad)).exitCode).toBe(1);
    }
    expect((await run("create", "--count")).exitCode).toBe(1);
    expect((await createInviteRepository(db).listUnused()).length).toBe(0);
  });

  it("lists unused codes by label, never the codes, and drops a code once used", async () => {
    const created = await run("create", "--count", "2");
    const codes = created.output.match(/[0-9A-Z]{4}(-[0-9A-Z]{4}){4}/g)!;

    let listed = await run("list");
    expect(listed.exitCode).toBe(0);
    expect(listed.output).toMatch(/^2 unused invite codes\./);
    for (const code of codes) expect(listed.output).not.toContain(code);

    const response = await app.inject({
      method: "POST",
      url: "/users",
      payload: registration("alice", codes[0]),
    });
    expect(response.statusCode).toBe(201);

    listed = await run("list");
    expect(listed.output).toMatch(/^1 unused invite code\./);
    expect(listed.output).not.toContain("alice");
    expect(listed.output).not.toContain(response.json().user.id);
  });

  it("prints usage for an unknown command", async () => {
    const { exitCode, output } = await run("delete");
    expect(exitCode).toBe(1);
    expect(output).toMatch(/Usage/);
  });
});
