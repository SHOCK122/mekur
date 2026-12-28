import { decryptEnvelope, encryptEnvelope } from "@schedule-app/crypto";
import type { EncryptedEnvelope } from "@schedule-app/shared";
import type { Session } from "../src/lib/session.js";

/** The server's part in keeping keyrings and events, in memory: opaque
 * envelopes, and a version check on the keyring. */
export function keyringServer(session: Session, contents: unknown = { entries: [] }) {
  const keep = (value: unknown) => encryptEnvelope(value, session.encryptionKey, "keyring");
  let envelope = keep(contents);
  let version = 1;
  const events = new Map<string, EncryptedEnvelope>();
  const requests: { url: string; method: string; body: string }[] = [];
  const reply = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body });

  const server = {
    events,
    requests,
    /** What is stored, decrypted. */
    contents: <T = Record<string, unknown> & { entries: Record<string, unknown>[] }>() =>
      decryptEnvelope<T>(envelope, session.encryptionKey),
    /** Another device saves. */
    elsewhere(change: (contents: any) => unknown) {
      envelope = keep(change(server.contents()));
      version += 1;
    },
    /** Called before each write of the keyring arrives. */
    beforeWrite: () => {},
    fetch: async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      requests.push({ url, method, body: String(init.body ?? "") });
      const body = init.body ? JSON.parse(init.body as string) : undefined;
      if (url === "/api/keyring" && method === "GET") return reply(200, { keyring: envelope, version });
      if (url === "/api/keyring") {
        server.beforeWrite();
        if (body.expectedVersion !== version) return reply(409, { error: "conflict" });
        envelope = body.envelope;
        version += 1;
        return reply(200, { version });
      }
      if (url === "/api/events/batch-read") {
        const found = (body.events as { eventId: string }[]).filter((e) => events.has(e.eventId));
        return reply(200, { events: found.map((e) => ({ id: e.eventId, envelope: events.get(e.eventId) })) });
      }
      const id = url.match(/^\/api\/events\/([^/]+)/)?.[1];
      if (url.endsWith("/capabilities")) return reply(201, { token: "minted" });
      if (id && method === "DELETE") {
        events.delete(id);
        return reply(204);
      }
      if (id && method === "PUT") events.set(id, body.envelope);
      if (id) return events.has(id) ? reply(200, { event: { id, envelope: events.get(id) } }) : reply(404);
      return reply(204);
    },
  };
  return server;
}
