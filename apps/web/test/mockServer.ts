import { vi } from "vitest";
import { encryptEnvelope, decryptEnvelope } from "@schedule-app/crypto";
import type { Session } from "../src/lib/session.js";
import type { EventContent } from "@schedule-app/shared";

export interface MockEvent {
  id: string;
  content: EventContent;
  /** Per-event key. Defaults to a key derived from the id so tests don't
   * have to manage key material they don't care about. */
  eventKey?: string;
  canEdit?: boolean;
}

/**
 * Stands in for the capability-model server: a keyring endpoint plus
 * batch-read, mirroring the real wire format. Tests that only care about
 * component behaviour shouldn't each have to re-implement this.
 */
export function stubCapabilityServer(session: Session, events: MockEvent[] = []) {
  const keyFor = (e: MockEvent) => e.eventKey ?? session.encryptionKey;

  const entries = events.map((e) => ({
    eventId: e.id,
    viewToken: `view-${e.id}`,
    editToken: e.canEdit === false ? undefined : `edit-${e.id}`,
    eventKey: keyFor(e),
    addedAt: "2026-01-01T00:00:00.000Z",
  }));

  const state = {
    keyring: entries.length
      ? encryptEnvelope({ entries }, session.encryptionKey, "keyring")
      : null,
    version: entries.length ? 1 : 0,
  };

  /** Events added through the API, as they were sent. */
  const added: { id: string; envelope: unknown }[] = [];

  const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";

    if (url === "/api/keyring" && method === "GET") {
      return { ok: true, status: 200, json: async () => ({ keyring: state.keyring, version: state.version }) };
    }
    if (url === "/api/keyring" && method === "PUT") {
      const body = JSON.parse(init!.body as string);
      if (body.expectedVersion !== state.version) {
        return { ok: false, status: 409, json: async () => ({ error: "conflict" }) };
      }
      state.keyring = body.envelope;
      state.version += 1;
      return { ok: true, status: 200, json: async () => ({ version: state.version }) };
    }
    if (url === "/api/events/batch-read") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          events: [
            ...events.map((e) => ({ id: e.id, envelope: encryptEnvelope(e.content, keyFor(e), "event") })),
            ...added,
          ].map((e) => ({ ...e, updatedAt: "2026-01-01T00:00:00.000Z" })),
        }),
      };
    }
    if (url === "/api/events" && method === "POST") {
      const id = `00000000-0000-4000-8000-${String(added.length + 1).padStart(12, "0")}`;
      added.push({ id, envelope: JSON.parse(init!.body as string).envelope });
      return {
        ok: true,
        status: 201,
        json: async () => ({ event: { id }, viewToken: "vt", editToken: "et" }),
      };
    }
    if (url === "/api/inbox" && method === "GET") {
      return { ok: true, status: 200, json: async () => ({ messages: [] }) };
    }
    if (url === "/api/friend-code") {
      return { ok: true, status: 200, json: async () => ({ friendCode: { code: "ABCD2345", createdAt: "x" } }) };
    }
    // Updates and deletes on individual events.
    if (url.startsWith("/api/events/")) {
      const index = added.findIndex((e) => method === "DELETE" && url.endsWith(e.id));
      if (index >= 0) added.splice(index, 1);
      return { ok: true, status: method === "DELETE" ? 204 : 200, json: async () => ({ event: { id: "x" } }) };
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  });

  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Decrypts the keyring entries most recently written to the stub. */
/** Without the entry that says since when things are carried along. */
export function lastKeyringWrite(fetchMock: ReturnType<typeof vi.fn>, session: Session) {
  const puts = fetchMock.mock.calls.filter(
    (c) => c[0] === "/api/keyring" && (c[1] as RequestInit | undefined)?.method === "PUT"
  );
  const last = puts[puts.length - 1];
  if (!last) return null;
  const body = JSON.parse((last[1] as RequestInit).body as string);
  const { entries } = decryptEnvelope<{ entries: { eventId: string }[] }>(body.envelope, session.encryptionKey);
  return entries.filter((entry) => entry.eventId !== "carry");
}

/** Decrypts the content of the most recent event update sent to the stub. */
export function lastEventUpdate(fetchMock: ReturnType<typeof vi.fn>, key: string): EventContent | null {
  const puts = fetchMock.mock.calls.filter(
    (c) => String(c[0]).startsWith("/api/events/") && (c[1] as RequestInit | undefined)?.method === "PUT"
  );
  const last = puts[puts.length - 1];
  if (!last) return null;
  const body = JSON.parse((last[1] as RequestInit).body as string);
  return decryptEnvelope<EventContent>(body.envelope, key);
}
