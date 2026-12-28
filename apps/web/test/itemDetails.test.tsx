import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptEnvelope, encryptEnvelope, generateKeyPair, generateSymmetricKey, openSealed } from "@schedule-app/crypto";
import { ShareEvent } from "../src/components/ShareEvent.js";
import { clearEventCaches, loadEventCache, loadTagCache, saveEventCache } from "../src/lib/eventCache.js";
import { acceptSharedEvent, createShareCode, decodeShareCode, leaveEvent, listEvents, updateEvent } from "../src/lib/events.js";
import { changedDetails, changedTags, readDetails, readTags, type ItemDetails, type TagDefinition } from "../src/lib/itemDetails.js";
import { changeItemDetails, changeTags, clearKeyringCache, findEntry } from "../src/lib/keyring.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { sendInvite } from "../src/lib/social.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const key = generateSymmetricKey();
const held = (n: number, more = {}) => ({ eventId: id(n), viewToken: "v", editToken: "e", eventKey: key, addedAt: "x", ...more });
const work = { id: "t-work", name: "SECRET-WORK" };
const life = { id: "t-life", name: "SECRET-LIFE" };
const details = { tags: [work.id], parent: id(7) };

let session: Session;
let server: ReturnType<typeof keyringServer>;
const start = (entries: unknown[]) => {
  clearKeyringCache();
  server = keyringServer(session, { entries });
  for (const n of [1, 2]) {
    server.events.set(id(n), encryptEnvelope({ title: `Event ${n}`, startTime: "2027-03-01T09:00:00.000Z" }, key, "event"));
  }
  vi.stubGlobal("fetch", vi.fn(server.fetch));
};
/** Another device does this just before the next write arrives here. */
const meanwhile = (entries: (entries: any[]) => unknown[]) => {
  server.beforeWrite = () => {
    server.beforeWrite = () => {};
    server.elsewhere((contents) => ({ ...contents, entries: entries(contents.entries) }));
  };
};
const shown = async (n: number) => (await listEvents(session)).events.find((e) => e.id === id(n));
const tag = (name: string) => (d: ItemDetails) => ({ ...d, tags: [...(d.tags ?? []), name] });

beforeEach(() => {
  localStorage.clear();
  session = testSession();
  start([held(1), held(2)]);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("private details", () => {
  it("are kept with the event in the keyring, and tags in a list of their own", async () => {
    await changeItemDetails(session, id(1), () => details);
    await changeTags(session, () => [work, life]);
    expect((await shown(1))!.privateDetails).toEqual(details);
    expect((await shown(2))!.privateDetails).toBeUndefined();
    const list = await listEvents(session);
    expect(list.tags).toEqual([work, life]);
    // The list isn't taken for an event.
    expect(list.events).toHaveLength(2);
    expect(list.unreadable).toEqual([]);

    await changeTags(session, (tags) => tags.map((t) => (t.id === work.id ? { ...t, name: "Job" } : t)));
    await changeItemDetails(session, id(1), () => ({}));
    expect((await listEvents(session)).tags).toEqual([{ ...work, name: "Job" }, life]);
    expect(server.contents().entries[0]).toEqual(held(1));
    expect(server.contents().entries).toHaveLength(3);
  });

  it("keep what two devices change at the same moment", async () => {
    start([held(1, { details: { tags: ["a"] } }), held(2)]);
    meanwhile(([one, ...rest]) => [{ ...one, details: { tags: ["a", "there"], parent: id(2) } }, ...rest]);
    await changeItemDetails(session, id(1), tag("here"));
    expect((await shown(1))!.privateDetails).toEqual({ tags: ["a", "there", "here"], parent: id(2) });

    meanwhile((entries) => [...entries, { itemKind: "tags", eventId: "tags", tags: [work] }]);
    await changeTags(session, (tags) => [...tags, life]);
    expect((await listEvents(session)).tags).toEqual([work, life]);
    expect(server.contents().entries.filter((e) => e.itemKind === "tags")).toHaveLength(1);

    // An event added there stays; one removed there isn't put back.
    meanwhile((entries) => [...entries.filter((e) => e.eventId !== id(1)), held(3)]);
    await expect(changeItemDetails(session, id(1), tag("late"))).rejects.toThrow(/no longer/);
    expect(server.contents().entries.map((e) => e.eventId)).toEqual([id(2), "tags", id(3)]);
  });

  it("survive a device that still runs a version from before them", async () => {
    await changeItemDetails(session, id(1), () => details);
    await changeTags(session, () => [work]);
    // What that version does: it reads and writes the entries only, expects
    // each to have an id, and rebuilds the one it adds to.
    server.elsewhere(({ entries }) => ({
      entries: entries
        .filter((e: any) => e.eventId.toLowerCase() !== id(2))
        .map((e: any) => (e.eventId === id(1) ? { ...e, viewToken: "new" } : e)),
    }));
    expect((await shown(1))!.privateDetails).toEqual(details);
    expect((await listEvents(session)).tags).toEqual([work]);
  });

  it("stay when the event is saved, or an invitation or code for it is accepted", async () => {
    start([held(1, { details, editToken: undefined }), held(2)]);
    await acceptSharedEvent(session, { eventId: id(1), viewToken: "v2", editToken: "e2", eventKey: key });
    expect(server.contents().entries[0]).toMatchObject({ details, editToken: "e2" });
    await updateEvent(session, (await shown(1))!, { title: "Renamed" });
    expect((await shown(1))!).toMatchObject({ title: "Renamed", privateDetails: details });
    // Leaving the event removes them with it.
    await leaveEvent(session, id(1));
    expect(JSON.stringify(server.contents())).not.toContain(work.id);
  });

  it("can't be set by whoever shares an event", async () => {
    start([]);
    await acceptSharedEvent(session, { eventId: id(1), viewToken: "v", eventKey: key, details } as never);
    server.events.set(id(1), encryptEnvelope({ title: "x", startTime: "2027-03-01T09:00:00.000Z", privateDetails: details }, key, "event"));
    // An invitation is checked before this, which drops unknown fields.
    expect(decodeShareCode(btoa(JSON.stringify({ eventId: id(1), viewToken: "v", eventKey: key, details })))).not.toHaveProperty("details");
    server.elsewhere(({ entries }) => ({ entries: entries.map(({ details: _, ...e }: any) => e) }));
    expect((await shown(1))!.privateDetails).toBeUndefined();
  });
});

describe("sharing an event", () => {
  const secrets = [work.id, work.name, id(7), "privateDetails", "details", "SECRET"];
  const expectNone = (value: unknown) => {
    for (const secret of secrets) expect(JSON.stringify(value)).not.toContain(secret);
  };
  beforeEach(async () => {
    await changeItemDetails(session, id(1), () => details);
    await changeTags(session, () => [work]);
  });

  it("never includes them in the event itself", async () => {
    await updateEvent(session, (await shown(1))!, { title: "Renamed" });
    expectNone(decryptEnvelope(server.events.get(id(1))!, key));
    expectNone(server.requests);
  });

  it("never includes them in an invitation or a code", async () => {
    const guest = generateKeyPair();
    const target = { userId: id(9), publicKey: guest.publicKey, displayName: "Bo", viaCode: false };
    // The whole entry, as a careless caller might pass it.
    await sendInvite(session, target as never, (await findEntry(session, id(1)))!);
    const sent = JSON.parse(server.requests.at(-1)!.body);
    const opened = openSealed(sent.envelope, guest.secretKey) as unknown;
    expect(JSON.stringify(opened)).toContain(id(1));
    expectNone(opened);
    expectNone(decodeShareCode(await createShareCode(session, id(1))));
  });

  it("never includes them in what the share dialog makes", async () => {
    render(<ShareEvent session={session} event={(await shown(1))!} onClose={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /code/i }));
    const code = await screen.findByDisplayValue(/^ey/).catch(() => screen.findByText(/^ey/));
    expectNone(decodeShareCode((code as HTMLInputElement).value || code.textContent!));
  });
});

describe("damaged or unknown details", () => {
  const odd = [undefined, null, 3, "x", [], {}, { tags: "a" }, { tags: [1, null, ""] }, { parent: "x" }, { parent: {} }];

  it("are ignored, and never hide an event or stop the keyring", async () => {
    for (const bad of odd) {
      expect(readDetails(bad)).toBeUndefined();
      start([held(1, { details: bad }), held(2), { itemKind: "tags", eventId: "tags", tags: bad }]);
      const list = await listEvents(session);
      expect(list.events).toHaveLength(2);
      expect(list.tags).toEqual([]);
      await changeItemDetails(session, id(1), tag("a"));
      await changeTags(session, () => [work]);
      expect((await shown(1))!.privateDetails).toEqual({ tags: ["a"] });
      expect((await listEvents(session)).tags).toEqual([work]);
    }
  });

  it("stay stored when something else is changed", () => {
    const stored = { tags: ["a", { later: 1 }, "a"], parent: "odd", later: [1] };
    expect(readDetails(stored)).toEqual({ tags: ["a"] });
    expect(changedDetails(stored, (d) => ({ ...d }))).toBe(stored);
    expect(changedDetails(stored, tag("b"))).toEqual({ tags: ["a", "b", { later: 1 }], parent: "odd", later: [1] });
    expect(changedDetails(stored, (d) => ({ ...d, parent: id(2) }))).toEqual({ ...stored, parent: id(2) });
    expect(changedDetails({ ...details }, () => ({}))).toBeUndefined();

    const tags = [{ ...work, colour: "red" }, 5, { id: "later" }, { ...work, name: "Twice" }, life];
    expect(readTags(tags)).toEqual([work, life]);
    const rename = (all: TagDefinition[]) => all.map((t) => (t === all[0] ? { ...t, name: "Job" } : t));
    expect(changedTags(tags, rename)).toEqual([{ ...work, name: "Job", colour: "red" }, life, 5, { id: "later" }]);
  });
});

describe("the offline copy", () => {
  it("has them, and removing it removes them", async () => {
    saveSession(session);
    await changeItemDetails(session, id(1), () => details);
    await changeTags(session, () => [work]);
    const { events, tags } = await listEvents(session);
    saveEventCache(session.userId, events, tags);
    expect(loadEventCache(session.userId)).toEqual(events);
    expect(loadEventCache(session.userId)![0]!.privateDetails).toEqual(details);
    expect(loadTagCache(session.userId)).toEqual([work]);
    expect(loadTagCache("someone-else")).toEqual([]);

    clearEventCaches();
    expect(loadEventCache(session.userId)).toBeNull();
    expect(loadTagCache(session.userId)).toEqual([]);
    expect(Object.values({ ...localStorage }).join()).not.toMatch(/SECRET-WORK|t-work/);
  });

  it("opens when it is damaged", () => {
    saveSession(session);
    saveEventCache(session.userId, [], [work]);
    const tagsKey = Object.keys(localStorage).find((k) => k.endsWith(":tags"))!;
    for (const bad of ["{", "null", "7", '[null,{"id":1}]']) {
      localStorage.setItem(tagsKey, bad);
      expect(loadTagCache(session.userId)).toEqual([]);
    }
  });
});
