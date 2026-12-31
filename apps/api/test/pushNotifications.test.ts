import { readFileSync } from "node:fs";
import { createDecipheriv, createECDH, hkdfSync, randomBytes, type ECDH } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Database } from "../src/db/pool.js";
import type { PushRequest } from "../src/lib/pushEndpoint.js";
import { setupTestApp, truncateAll, registerUser, auth, SEALED_ENVELOPE } from "./testHelpers.js";

const sendMock = vi.fn<(request: PushRequest) => Promise<number>>();

// Only the network step is replaced; web-push really encrypts and signs.
vi.mock("../src/lib/pushEndpoint.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/pushEndpoint.js")>()),
  sendPushRequest: (request: PushRequest) => sendMock(request),
}));

/** Decrypts a push the way a browser does (RFC 8188 and RFC 8291). */
function decryptPush(body: Buffer, keys: { p256dh: string; auth: string }, ecdh: ECDH): unknown {
  const salt = body.subarray(0, 16);
  const keyLength = body[20]!;
  const senderKey = body.subarray(21, 21 + keyLength);
  const hkdf = (secret: Buffer, salt: Buffer, info: Buffer, length: number) =>
    Buffer.from(hkdfSync("sha256", secret, salt, info, length));
  const ikm = hkdf(
    ecdh.computeSecret(senderKey),
    Buffer.from(keys.auth, "base64url"),
    Buffer.concat([Buffer.from("WebPush: info\0"), Buffer.from(keys.p256dh, "base64url"), senderKey]),
    32
  );
  const key = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const record = body.subarray(21 + keyLength);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce).setAuthTag(record.subarray(-16));
  const plain = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}

/** Keys of the shape a browser creates. */
function browserKeys() {
  const ecdh = createECDH("prime256v1");
  return { p256dh: ecdh.generateKeys("base64url"), auth: randomBytes(16).toString("base64url") };
}

async function subscribe(app: FastifyInstance, token: string, endpoint: string, keys = browserKeys()) {
  return app.inject({
    method: "POST",
    url: "/push-subscriptions",
    headers: auth(token),
    payload: { endpoint, keys },
  });
}

async function deliver(app: FastifyInstance, token: string, recipientId: string) {
  return app.inject({
    method: "POST",
    url: "/inbox/deliver",
    headers: auth(token),
    payload: { recipientId, envelope: SEALED_ENVELOPE },
  });
}

describe("push notifications", () => {
  let app: FastifyInstance;
  let db: Database;

  beforeAll(async () => {
    ({ app, db } = await setupTestApp());
  });

  beforeEach(async () => {
    await truncateAll(db);
    sendMock.mockReset();
    sendMock.mockResolvedValue(201);
  });

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  it("exposes the VAPID public key without authentication", async () => {
    const response = await app.inject({ method: "GET", url: "/push/vapid-public-key" });
    expect(response.statusCode).toBe(200);
    expect(typeof response.json().publicKey).toBe("string");
  });

  it("requires auth to subscribe", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/push-subscriptions",
      payload: { endpoint: "https://push.example.com/abc", keys: { p256dh: "a", auth: "b" } },
    });
    expect(response.statusCode).toBe(401);
  });

  it("subscribes and can unsubscribe", async () => {
    const user = await registerUser(app, "subuser1");
    const endpoint = "https://push.example.com/subuser1-device";

    const subResp = await subscribe(app, user.token, endpoint);
    expect(subResp.statusCode).toBe(204);

    const unsubResp = await app.inject({
      method: "DELETE",
      url: "/push-subscriptions",
      headers: auth(user.token),
      payload: { endpoint },
    });
    expect(unsubResp.statusCode).toBe(204);
  });

  it("cannot unsubscribe someone else's subscription", async () => {
    const alice = await registerUser(app, "alicesub");
    const bob = await registerUser(app, "bobsub");
    const endpoint = "https://push.example.com/alice-device";
    await subscribe(app, alice.token, endpoint);

    const response = await app.inject({
      method: "DELETE",
      url: "/push-subscriptions",
      headers: auth(bob.token),
      payload: { endpoint },
    });
    expect(response.statusCode).toBe(404);
  });

  it("notifies a recipient when a capability is delivered to their inbox", async () => {
    // Under the capability model the server never knows an event's
    // participants, so delivery is the only moment it can legitimately
    // identify someone to notify.
    const sender = await registerUser(app, "sender1");
    const recipient = await registerUser(app, "recipient1");
    const ecdh = createECDH("prime256v1");
    const keys = { p256dh: ecdh.generateKeys("base64url"), auth: randomBytes(16).toString("base64url") };
    await subscribe(app, recipient.token, "https://push.example.com/recipient-device", keys);

    const delivered = await app.inject({
      method: "POST",
      url: "/inbox/deliver",
      headers: auth(sender.token),
      payload: {
        recipientId: recipient.userId,
        envelope: { ...SEALED_ENVELOPE, ciphertext: "c2VjcmV0" },
      },
    });
    expect(delivered.statusCode).toBe(204);

    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    const request = sendMock.mock.calls[0]![0];
    expect(request.endpoint).toBe("https://push.example.com/recipient-device");
    expect(request.method).toBe("POST");
    expect(request.headers).toMatchObject({
      "Content-Encoding": "aes128gcm",
      Authorization: expect.stringMatching(/^vapid t=/),
    });
    // The server cannot read the envelope, so the payload cannot describe
    // what was shared even in principle.
    const payload = decryptPush(request.body!, keys, ecdh);
    expect(payload).toEqual({ title: "mekur", body: "You have something new in mekur." });
    // What the app shows for a push it can't read.
    const worker = readFileSync(new URL("../../web/sw.ts", import.meta.url), "utf8");
    expect(worker).toContain(`{ title: "mekur", body: "You have something new in mekur." }`);
  }, 20_000);

  it("prunes a subscription the push service reports as gone (410), without failing delivery", async () => {
    const sender = await registerUser(app, "sender2");
    const recipient = await registerUser(app, "recipient2");
    const endpoint = "https://push.example.com/dead-device";
    await subscribe(app, recipient.token, endpoint);

    sendMock.mockResolvedValueOnce(410);

    const delivered = await app.inject({
      method: "POST",
      url: "/inbox/deliver",
      headers: auth(sender.token),
      payload: { recipientId: recipient.userId, envelope: SEALED_ENVELOPE },
    });
    // A failed push must never break the delivery that triggered it.
    expect(delivered.statusCode).toBe(204);

    await vi.waitFor(async () => expect(await storedEndpoints(recipient.userId)).toEqual([]));
  }, 20_000);

  async function storedEndpoints(userId: string): Promise<string[]> {
    const { rows } = await db.query<{ endpoint: string }>(
      "SELECT endpoint FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at, id",
      [userId]
    );
    return rows.map((row) => row.endpoint);
  }

  it("accepts endpoints of the kind browsers create", async () => {
    const user = await registerUser(app, "browsers");
    const endpoints = [
      `https://fcm.googleapis.com/fcm/send/${"a".repeat(160)}`,
      `https://updates.push.services.mozilla.com/wpush/v2/${"b".repeat(200)}`,
      `https://web.push.apple.com/${"c".repeat(180)}`,
      `https://wns2-by3p.notify.windows.com/w/?token=${"d".repeat(400)}`,
    ];
    for (const endpoint of endpoints) {
      expect((await subscribe(app, user.token, endpoint)).statusCode, endpoint).toBe(204);
    }
    expect(await storedEndpoints(user.userId)).toEqual(endpoints);
  });

  it("rejects an endpoint or key that isn't in the accepted form", async () => {
    const user = await registerUser(app, "badform");
    const ok = "https://push.example.com/x";
    const keys = browserKeys();
    const cases: [string, typeof keys][] = [
      ["http://push.example.com/x", keys],
      ["https://push.example.com:8443/x", keys],
      ["https://user:pw@push.example.com/x", keys],
      ["https://10.0.0.1/x", keys],
      [`https://push.example.com/${"x".repeat(2048)}`, keys],
      [ok, { ...keys, p256dh: "a".repeat(129) }],
      [ok, { ...keys, auth: "a".repeat(129) }],
    ];
    for (const [endpoint, k] of cases) {
      const response = await subscribe(app, user.token, endpoint, k);
      expect(response.statusCode, endpoint.slice(0, 60)).toBe(400);
    }
    expect(await storedEndpoints(user.userId)).toEqual([]);
  });

  it("skips a stored subscription that isn't in the accepted form, and still sends to the others", async () => {
    const sender = await registerUser(app, "sender3");
    const recipient = await registerUser(app, "recipient3");
    const old = ["http://push.example.com/old", "https://push.example.com:8443/old", "https://10.0.0.1/old"];
    for (const endpoint of old) {
      const { p256dh, auth: authSecret } = browserKeys();
      await db.query(
        "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)",
        [recipient.userId, endpoint, p256dh, authSecret]
      );
    }
    await subscribe(app, recipient.token, "https://push.example.com/current");

    expect((await deliver(app, sender.token, recipient.userId)).statusCode).toBe(204);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalled());
    expect(sendMock.mock.calls.map(([request]) => request.endpoint)).toEqual([
      "https://push.example.com/current",
    ]);

    // Such a row can still be removed by its owner.
    const removed = await app.inject({
      method: "DELETE",
      url: "/push-subscriptions",
      headers: auth(recipient.token),
      payload: { endpoint: old[0] },
    });
    expect(removed.statusCode).toBe(204);
  });

  it("answers a delivery without waiting for the push service", async () => {
    const sender = await registerUser(app, "sender4");
    const recipient = await registerUser(app, "recipient4");
    await subscribe(app, recipient.token, "https://push.example.com/slow");
    let finish!: (status: number) => void;
    sendMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

    expect((await deliver(app, sender.token, recipient.userId)).statusCode).toBe(204);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    finish(201);
  });

  it("delivers even when sending fails, whatever the cause", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const sender = await registerUser(app, "sender5");
    const recipient = await registerUser(app, "recipient5");
    await subscribe(app, recipient.token, "https://push.example.com/failing");

    sendMock.mockRejectedValueOnce(new Error("network"));
    expect((await deliver(app, sender.token, recipient.userId)).statusCode).toBe(204);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));

    // The list of subscriptions can't be read either.
    await db.query("ALTER TABLE push_subscriptions RENAME TO push_subscriptions_away");
    try {
      expect((await deliver(app, sender.token, recipient.userId)).statusCode).toBe(204);
      await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      await db.query("ALTER TABLE push_subscriptions_away RENAME TO push_subscriptions");
      process.off("unhandledRejection", unhandled);
    }
    expect(unhandled).not.toHaveBeenCalled();
    expect(await storedEndpoints(recipient.userId)).toHaveLength(1); // kept: only 404 and 410 prune
  });

  it("keeps the 20 newest subscriptions, counting a renewed one as new", async () => {
    const user = await registerUser(app, "manydevices");
    const other = await registerUser(app, "otherdevices");
    const url = (n: number) => `https://push.example.com/device-${n}`;
    await subscribe(app, other.token, "https://push.example.com/other");
    for (let n = 1; n <= 20; n++) await subscribe(app, user.token, url(n));
    await subscribe(app, user.token, url(1));
    await subscribe(app, user.token, url(21));

    const kept = await storedEndpoints(user.userId);
    expect(kept).toHaveLength(20);
    expect(kept).not.toContain(url(2));
    expect(kept).toContain(url(1));
    expect(kept.at(-1)).toBe(url(21));
    expect(await storedEndpoints(other.userId)).toHaveLength(1);
  });

  it("holds the limit when subscriptions arrive at the same time", async () => {
    const user = await registerUser(app, "simultaneous");
    const responses = await Promise.all(
      Array.from({ length: 40 }, (_, n) => subscribe(app, user.token, `https://push.example.com/at-once-${n}`))
    );
    expect(new Set(responses.map((r) => r.statusCode))).toEqual(new Set([204]));
    expect(await storedEndpoints(user.userId)).toHaveLength(20);
  });

  it("sends to at most 20 subscriptions when more are already stored", async () => {
    const sender = await registerUser(app, "sender6");
    const recipient = await registerUser(app, "recipient6");
    const keys = browserKeys();
    await db.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       SELECT $1, 'https://push.example.com/stored-' || n, $2, $3 FROM generate_series(1, 30) n`,
      [recipient.userId, keys.p256dh, keys.auth]
    );
    await deliver(app, sender.token, recipient.userId);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(20));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sendMock).toHaveBeenCalledTimes(20);
  });
});
