import { createECDH, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../src/db/pool.js";
import type { PushRequest } from "../src/lib/pushEndpoint.js";
import { MAX_ACTIVE_PUSHES, MAX_WAITING_PUSHES } from "../src/services/notificationService.js";
import { auth, registerUser, SEALED_ENVELOPE, setupTestApp, truncateAll } from "./testHelpers.js";

/** Every push sent so far, each left in progress until settled here. */
interface Sent {
  endpoint: string;
  succeed: () => void;
  fail: (error: Error) => void;
}
let sent: Sent[] = [];
let holding = true;

vi.mock("../src/lib/pushEndpoint.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/pushEndpoint.js")>()),
  sendPushRequest: ({ endpoint }: PushRequest) =>
    new Promise<number>((resolve, reject) => {
      sent.push({ endpoint, succeed: () => resolve(201), fail: reject });
      if (!holding) resolve(201);
    }),
}));

describe("push sending limits", () => {
  let app: FastifyInstance;
  let db: Database;

  beforeAll(async () => {
    ({ app, db } = await setupTestApp());
  });
  beforeEach(async () => {
    await truncateAll(db);
    sent = [];
    holding = true;
  });
  // Let everything finish, so no place is still taken in the next test.
  afterEach(async () => {
    holding = false;
    sent.forEach((push) => push.succeed());
    await settled();
  });
  afterAll(async () => {
    await app.close();
    await db.end();
  });

  /** Waits until no further push starts for a while. */
  async function settled() {
    let before = -1;
    while (sent.length !== before) {
      before = sent.length;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  async function recipientWithDevices(name: string, devices: number) {
    const user = await registerUser(app, name);
    const ecdh = createECDH("prime256v1");
    await db.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       SELECT $1, 'https://push.example.com/' || $2 || '-' || n, $3, $4 FROM generate_series(1, $5::int) n`,
      [user.userId, name, ecdh.generateKeys("base64url"), randomBytes(16).toString("base64url"), devices]
    );
    return user.userId;
  }

  async function deliver(token: string, recipientId: string) {
    const response = await app.inject({
      method: "POST",
      url: "/inbox/deliver",
      headers: auth(token),
      payload: { recipientId, envelope: SEALED_ENVELOPE },
    });
    expect(response.statusCode).toBe(204);
  }

  async function inboxSize(recipientId: string) {
    const { rows } = await db.query("SELECT 1 FROM inbox_messages WHERE recipient_id = $1", [recipientId]);
    return rows.length;
  }

  it("sends a burst to one user as one round and one more after it", async () => {
    const { token } = await registerUser(app, "burstsender");
    const recipient = await recipientWithDevices("burst", 2);
    await deliver(token, recipient);
    await vi.waitFor(() => expect(sent).toHaveLength(2));

    await Promise.all(Array.from({ length: 10 }, () => deliver(token, recipient)));
    await settled();
    expect(sent).toHaveLength(2);

    sent.forEach((push) => push.succeed());
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    sent.forEach((push) => push.succeed());
    await settled();
    expect(sent).toHaveLength(4);
    expect(await inboxSize(recipient)).toBe(11);

    // And the user can be notified again afterwards.
    await deliver(token, recipient);
    await vi.waitFor(() => expect(sent).toHaveLength(6));
  });

  it("doesn't hold up one user's notification for another's", async () => {
    const { token } = await registerUser(app, "twosender");
    const [first, second] = [await recipientWithDevices("first", 1), await recipientWithDevices("second", 1)];
    await deliver(token, first);
    await deliver(token, second);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });

  it("limits a burst across many users, and still sends them all", async () => {
    const { token } = await registerUser(app, "manysender");
    const recipients = await Promise.all(Array.from({ length: 5 }, (_, n) => recipientWithDevices(`many${n}`, 20)));
    await Promise.all(recipients.map((id) => deliver(token, id)));
    await settled();
    expect(sent).toHaveLength(MAX_ACTIVE_PUSHES);

    holding = false;
    sent.forEach((push) => push.succeed());
    await settled();
    expect(new Set(sent.map((push) => push.endpoint)).size).toBe(100);
  });

  it("frees the place of a push that fails or times out", async () => {
    const { token } = await registerUser(app, "failsender");
    const recipients = await Promise.all(Array.from({ length: 3 }, (_, n) => recipientWithDevices(`fail${n}`, 20)));
    await Promise.all(recipients.map((id) => deliver(token, id)));
    await settled();
    expect(sent).toHaveLength(MAX_ACTIVE_PUSHES);

    sent[0]!.fail(new Error("socket hang up"));
    sent[1]!.fail(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    await settled();
    expect(sent).toHaveLength(MAX_ACTIVE_PUSHES + 2);
  });

  it("drops pushes once the waiting list is full, but still delivers and recovers", async () => {
    const { token } = await registerUser(app, "fullsender");
    const count = (MAX_ACTIVE_PUSHES + MAX_WAITING_PUSHES) / 20 + 2;
    const recipients = await Promise.all(
      Array.from({ length: Math.ceil(count) }, (_, n) => recipientWithDevices(`full${n}`, 20))
    );
    await Promise.all(recipients.map((id) => deliver(token, id)));
    await settled();
    expect(sent).toHaveLength(MAX_ACTIVE_PUSHES);
    for (const id of recipients) expect(await inboxSize(id)).toBe(1);

    holding = false;
    sent.forEach((push) => push.succeed());
    await settled();
    expect(sent).toHaveLength(MAX_ACTIVE_PUSHES + MAX_WAITING_PUSHES);

    await deliver(token, recipients.at(-1)!);
    await vi.waitFor(() => expect(sent).toHaveLength(MAX_ACTIVE_PUSHES + MAX_WAITING_PUSHES + 20));
  });
});
