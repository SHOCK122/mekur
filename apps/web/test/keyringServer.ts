import { decryptEnvelope, encryptEnvelope } from "@schedule-app/crypto";
import type { EncryptedEnvelope } from "@schedule-app/shared";
import type { Session } from "../src/lib/session.js";

interface Stored {
  events: Map<string, EncryptedEnvelope>;
  savedAt: Map<string, number>;
}

/** The server's part in keeping keyrings and events, in memory: opaque
 * envelopes, and a version check on the keyring. `same` is the server of
 * another person: their events are in one place. */
export function keyringServer(session: Session, contents: unknown = { entries: [] }, same?: Pick<Stored, "events" | "savedAt">) {
  const keep = (value: unknown) => encryptEnvelope(value, session.encryptionKey, "keyring");
  let envelope = keep(contents);
  let version = 1;
  const { events, savedAt }: Stored = same ?? { events: new Map(), savedAt: new Map() };
  const requests: { url: string; method: string; body: string }[] = [];
  const reply = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body });

  const server = {
    events,
    savedAt,
    requests,
    /** The server's clock. */
    now: () => Date.now(),
    /** Called before a save of an event is looked at, and before its answer
     * is sent. Either can throw, as when the connection is lost. */
    beforeSave: async (_id: string) => {},
    afterSave: async (_id: string) => {},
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
        const updatedAt = (id: string) => new Date(savedAt.get(id) ?? 0).toISOString();
        return reply(200, {
          events: found.map((e) => ({ id: e.eventId, envelope: events.get(e.eventId), updatedAt: updatedAt(e.eventId) })),
        });
      }
      const save = (id: string) => {
        events.set(id, body.envelope);
        savedAt.set(id, server.now());
        return { id, envelope: body.envelope, updatedAt: new Date(server.now()).toISOString() };
      };
      if (url === "/api/events") {
        const made = savedAt.size + 1;
        const id = `00000000-0000-4000-a000-${String(made).padStart(12, "0")}`;
        return reply(201, { event: save(id), viewToken: `view-${made}`, editToken: `edit-${made}` });
      }
      const id = url.match(/^\/api\/events\/([^/]+)/)?.[1];
      if (url.endsWith("/capabilities")) return reply(201, { token: "minted" });
      if (id && method === "DELETE") {
        events.delete(id);
        return reply(204);
      }
      if (id && method === "PUT") {
        await server.beforeSave(id);
        const stored = events.get(id);
        if (!stored) return reply(404);
        if (body.expectedNonce !== undefined && body.expectedNonce !== stored.nonce) return reply(409);
        const event = save(id);
        await server.afterSave(id);
        return reply(200, { event });
      }
      const updatedAt = new Date(savedAt.get(id ?? "") ?? 0).toISOString();
      if (id) return events.has(id) ? reply(200, { event: { id, envelope: events.get(id), updatedAt } }) : reply(404);
      return reply(204);
    },
  };
  return server;
}
