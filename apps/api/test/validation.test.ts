import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Database } from "../src/db/pool.js";
import { isValidUuid } from "../src/lib/params.js";
import { setupTestApp, truncateAll, registerUser, auth, ENVELOPE, SEALED_ENVELOPE } from "./testHelpers.js";

/** A well-formed id that isn't a UUID by RFC 9562: its version and variant
 * digits are out of range. Postgres accepts it all the same. */
const NON_RFC_ID = "11111111-1111-f111-c111-111111111111";

describe("request validation", () => {
  let app: FastifyInstance;
  let db: Database;
  let token: string;

  beforeAll(async () => {
    ({ app, db } = await setupTestApp());
  });

  beforeEach(async () => {
    await truncateAll(db);
    ({ token } = await registerUser(app, "validator"));
  });

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  const send = (method: "POST" | "PUT" | "DELETE", url: string, payload: object) =>
    app.inject({ method, url, headers: auth(token, "some-capability"), payload });

  it("answers every invalid body with a 400 that names the field", async () => {
    const id = crypto.randomUUID();
    const cases: ["POST" | "PUT" | "DELETE", string, object, (string | number)[]][] = [
      ["POST", "/users", {}, ["username"]],
      ["POST", "/sessions", {}, ["username"]],
      ["POST", "/events", { envelope: { ...ENVELOPE, v: 2 } }, ["envelope", "v"]],
      ["POST", "/events/batch-read", { events: [{ eventId: "nope", token: "t" }] }, ["events", 0, "eventId"]],
      ["PUT", `/events/${id}`, {}, ["envelope"]],
      ["POST", `/events/${id}/capabilities`, { level: "admin" }, ["level"]],
      ["POST", `/events/${id}/capabilities/revoke`, {}, ["token"]],
      ["PUT", "/keyring", { envelope: ENVELOPE, expectedVersion: -1 }, ["expectedVersion"]],
      ["POST", "/inbox/deliver", { recipientId: "nope", envelope: SEALED_ENVELOPE }, ["recipientId"]],
      ["POST", "/tags/resolve", {}, ["tag"]],
      ["POST", "/api-keys", {}, ["name"]],
      ["POST", "/push-subscriptions", { endpoint: "nope", keys: { p256dh: "a", auth: "b" } }, ["endpoint"]],
      ["DELETE", "/push-subscriptions", { endpoint: "nope" }, ["endpoint"]],
    ];
    for (const [method, url, payload, path] of cases) {
      const response = await send(method, url, payload);
      const label = `${method} ${url}`;
      expect(response.statusCode, label).toBe(400);
      const body = response.json();
      expect(body.error, label).toBe("Invalid request");
      expect(body.details[0], label).toMatchObject({ path, message: expect.stringMatching(/./) });
    }
  });

  it("keeps the custom username message, and never echoes the credentials sent", async () => {
    const response = await send("POST", "/users", {
      username: "Not Allowed",
      displayName: "x",
      publicKey: "p".repeat(65),
      authKey: "secret-auth-key",
      authSalt: "secret-salt",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().details[0].message).toBe("username must be lowercase letters, numbers, _ . -");
    expect(response.body).not.toContain("secret-");
    expect(response.body).not.toContain("ppp");
  });

  it("still accepts any id Postgres accepts, not only RFC 9562 UUIDs", async () => {
    expect(isValidUuid(NON_RFC_ID)).toBe(true);
    expect(isValidUuid(crypto.randomUUID())).toBe(true);
    expect(isValidUuid("not-a-uuid")).toBe(false);
    // One unknown id must not fail the whole batch.
    const batch = await send("POST", "/events/batch-read", { events: [{ eventId: NON_RFC_ID, token: "t" }] });
    expect(batch.statusCode).toBe(200);
    expect(batch.json()).toEqual({ events: [] });
    const deliver = await send("POST", "/inbox/deliver", { recipientId: NON_RFC_ID, envelope: SEALED_ENVELOPE });
    expect(deliver.statusCode).toBe(404);
  });

  it("accepts a capability expiry without seconds, null, or left out", async () => {
    const created = (await send("POST", "/events", { envelope: ENVELOPE })).json();
    for (const extra of [{ expiresAt: "2099-01-01T10:00Z" }, { expiresAt: null }, {}]) {
      const response = await app.inject({
        method: "POST",
        url: `/events/${created.event.id}/capabilities`,
        headers: auth(token, created.editToken),
        payload: { level: "view", ...extra },
      });
      expect(response.statusCode, JSON.stringify(extra)).toBe(201);
    }
  });

  it("rejects a keyring version too large to be exact with a 400", async () => {
    const response = await send("PUT", "/keyring", { envelope: ENVELOPE, expectedVersion: 2 ** 53 });
    expect(response.statusCode).toBe(400);
  });

  it("rejects an oversized list cheaply (GHSA-mrhx-c7xc-m3w5)", async () => {
    // As many invalid elements as fit under the 256KB body limit. Before
    // zod 4.6.6 each one added an issue, and the reply was over 10MB.
    const response = await send("POST", "/events/batch-read", { events: Array(120_000).fill(0) });
    expect(response.statusCode).toBe(400);
    expect(response.json().details).toHaveLength(1);
    expect(response.body.length).toBeLessThan(1024);
  });

  it("refuses bodies over the size limits outright", async () => {
    const pad = (bytes: number) => ({ envelope: { ...ENVELOPE, ciphertext: "A".repeat(bytes) }, expectedVersion: 0 });
    expect((await send("POST", "/events", pad(256 * 1024))).statusCode).toBe(413);
    expect((await send("PUT", "/keyring", pad(1536 * 1024))).statusCode).toBe(413);
    // Under the body limit, but over the envelope's own cap.
    expect((await send("PUT", "/keyring", pad(1024 * 1024 + 1))).statusCode).toBe(400);
  });
});
