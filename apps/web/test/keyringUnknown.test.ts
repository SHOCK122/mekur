import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptEnvelope, generateSymmetricKey } from "@schedule-app/crypto";
import { deleteEvent, leaveEvent, listEvents, updateEvent } from "../src/lib/events.js";
import { addKeyringEntry, clearKeyringCache, findEntry, loadKeyring } from "../src/lib/keyring.js";
import type { Session } from "../src/lib/session.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const key = generateSymmetricKey();
const held = (n: number, more = {}) => ({ eventId: id(n), viewToken: "v", editToken: "e", eventKey: key, addedAt: "x", ...more });

let session: Session;
let server: ReturnType<typeof keyringServer>;
const start = (contents: unknown) => {
  server = keyringServer(session, contents);
  for (const n of [1, 2]) {
    server.events.set(id(n), encryptEnvelope({ title: `Event ${n}`, startTime: "2027-03-01T09:00:00.000Z" }, key, "event"));
  }
  vi.stubGlobal("fetch", vi.fn(server.fetch));
};

beforeEach(() => {
  clearKeyringCache();
  session = testSession();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what a newer version keeps in the keyring", () => {
  const later = { later: { deep: [1, null] }, other: "x" };

  it("stays, beside the entries and in them, whatever is saved", async () => {
    start({ ...later, entries: [held(1, { new: { a: 1 } }), held(2, { new: 2 })] });
    await addKeyringEntry(session, { eventId: id(3), viewToken: "v", eventKey: key });
    await addKeyringEntry(session, { eventId: id(1), viewToken: "other", eventKey: key });
    await leaveEvent(session, id(3));
    await deleteEvent(session, id(2));
    expect(server.contents()).toEqual({ ...later, entries: [held(1, { new: { a: 1 } })] });
  });

  it("stays when that version saves at the same moment", async () => {
    start({ entries: [held(1)] });
    server.beforeWrite = () => {
      server.beforeWrite = () => {};
      server.elsewhere((contents) => ({ ...contents, ...later }));
    };
    await addKeyringEntry(session, { eventId: id(3), viewToken: "v", eventKey: key });
    expect(server.contents()).toMatchObject(later);
    expect(server.contents().entries).toHaveLength(2);
  });
});

describe("a damaged keyring", () => {
  it("shows the events that are fine, and keeps the rest", async () => {
    const odd = [null, 7, "x", [], {}, { eventId: 5 }];
    start({ entries: [...odd, held(1)] });
    const { events } = await listEvents(session);
    expect(events.map((e) => e.title)).toEqual(["Event 1"]);
    expect(await findEntry(session, id(1))).toEqual(held(1));
    await updateEvent(session, events[0]!, { title: "Renamed" });
    await addKeyringEntry(session, { eventId: id(2), viewToken: "v", eventKey: key });
    await leaveEvent(session, id(2));
    expect(server.contents().entries).toEqual([...odd, held(1)]);
  });

  it("is never replaced when it can't be read", async () => {
    for (const contents of [{ entries: { a: 1 } }, { entries: null }, [], null, "x"]) {
      clearKeyringCache();
      start(contents);
      await expect(loadKeyring(session)).rejects.toThrow(/can't be read/);
      await expect(addKeyringEntry(session, { eventId: id(1), viewToken: "v", eventKey: key })).rejects.toThrow(/can't be read/);
      expect(server.contents()).toEqual(contents);
    }
    start({});
    expect((await loadKeyring(session)).entries).toEqual([]);
  });
});
