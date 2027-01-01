import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptEnvelope, encryptEnvelope, encryptPart, generateSymmetricKey } from "@schedule-app/crypto";
import type { EventContent } from "@schedule-app/shared";
import type { Session } from "../src/lib/session.js";
import { openSection, readGroup, sectionKeys } from "../src/lib/groupFile.js";
import { dayKey, stateIn, type CheckState } from "../src/lib/stateFile.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

/** Ada shares with Sam, and sometimes with others. */
let ada: Session;
let sam: Session;
let servers: { ada: ReturnType<typeof keyringServer>; sam: ReturnType<typeof keyringServer> };
/** Called before each request, with how many there were. */
let arriving: (url: string, method: string) => void;
/** The same after it was carried out, before the answer is there. */
let answered: (url: string, method: string) => void;

const PLANTS = "00000000-0000-4000-8000-00000000000a";
const PARTY = "00000000-0000-4000-8000-00000000000b";
const LIST = "00000000-0000-4000-8000-00000000000c";
const keys: Record<string, string> = {};
const CONTENT: Record<string, EventContent> = {
  [PLANTS]: { title: "Water the plants", startTime: "2026-01-01T09:00:00.000Z", recurrence: { freq: "DAILY" } as EventContent["recurrence"] },
  [PARTY]: { title: "Book the party" },
  [LIST]: { title: "Shopping", entries: [{ id: "milk", text: "Milk" }, { id: "eggs", text: "Eggs" }] },
};
const DAY1 = dayKey("2026-01-01", "09:00");
const DAY2 = dayKey("2026-01-02", "09:00");

async function device(session: Session) {
  vi.resetModules();
  const sync = await import("../src/lib/stateFileSync.js");
  const { listEvents } = await import("../src/lib/events.js");
  const { saveEventCache, loadEventCache } = await import("../src/lib/eventCache.js");
  const { isChecked } = await import("../src/lib/checkoffs.js");
  let storage: Record<string, string> = { "schedule-app:session": JSON.stringify(session) };
  const swap = (next: Record<string, string>) => {
    const before = { ...localStorage };
    localStorage.clear();
    for (const [key, value] of Object.entries(next)) localStorage.setItem(key, value);
    return before;
  };
  async function on<T>(action: () => T | Promise<T>): Promise<T> {
    const others = swap(storage);
    try {
      return await action();
    } finally {
      storage = swap(others);
    }
  }
  const events = () => loadEventCache(session.userId) ?? [];
  const known = () => ({ file: sync.knownCheckoffs(session), older: [], shared: sync.knownSharedStates(session, events()) });
  const me = {
    on,
    refresh: () => on(async () => saveEventCache(session.userId, (await listEvents(session)).events)),
    check: (item: string, occurrence = "", state: CheckState = "done") =>
      on(() => {
        const { file, shared } = known();
        sync.addChange(session, shared.get(item)?.file ?? file, { item, state, occurrence });
      }),
    sync: () => on(() => sync.syncCheckoffs(session)),
    /** As when the app is opened. */
    open: async () => {
      await me.refresh();
      await me.sync();
    },
    waiting: () => on(() => sync.waitingChanges(session).length),
    /** What this device shows without the network. */
    shows: (item: string, occurrence = "") => on(() => isChecked(known(), { eventId: item, occurrence })),
    /** What its private file says. */
    private: (item: string, occurrence = "") => on(() => stateIn(known().file, item, occurrence)),
    /** "dismissed" or "none". */
    dismissed: async (item: string, occurrence = "") => ((await me.private(item, occurrence)) === "dismissed" ? "dismissed" : "none"),
    share: (ids: string[], person: string | null) => on(() => sync.shareCheckoffs(session, ids, person)),
    forget: () => on(() => localStorage.setItem("x", "x")).then(() => (storage = { "schedule-app:session": JSON.stringify(session) })),
    storage: () => storage,
  };
  await me.refresh();
  return me;
}
type Device = Awaited<ReturnType<typeof device>>;

const stored = (id: string) => decryptEnvelope<EventContent>(servers.ada.events.get(id)!, keys[id]!);
const fileOf = (id: string) => stored(id).checkoffFile!;
const contentsOf = (file: { eventId: string; eventKey: string }) =>
  decryptEnvelope<{ sections: Record<string, string>; closed?: boolean }>(servers.ada.events.get(file.eventId)!, file.eventKey);
/** Everyone who did something in a section, and whether it is done. */
function inGroup(id: string, occurrence = ""): CheckState[] {
  const at = fileOf(id);
  const section = openSection(readGroup(contentsOf(at)), at.eventId, keys[id]!, Date.now());
  if (section.kind !== "here") throw new Error(section.kind);
  const people = new Set([...[...section.state.rows.values()].map((row) => row.person), ...[...section.state.log.values()].map((e) => e.by)]);
  return [...people].map((person) => stateIn(section.state, "i", occurrence, person)).filter((state) => state !== "none");
}
const privateText = () => {
  const entry = servers.ada.contents().entries.find((e) => e.itemKind === "checkoffs") as any;
  return entry ? JSON.stringify(decryptEnvelope(servers.ada.events.get(entry.file.eventId)!, entry.file.eventKey)) : "";
};
const entry = (id: string, canEdit: boolean) => ({
  eventId: id, viewToken: `view-${id}`, ...(canEdit ? { editToken: `edit-${id}` } : {}), eventKey: keys[id]!, addedAt: "2026-01-01T00:00:00.000Z",
});
/** What an invitation does. */
const give = (...ids: string[]) =>
  servers.sam.elsewhere((c) => ({ ...c, entries: [...c.entries, ...ids.map((id) => entry(id, true))] }));

beforeEach(() => {
  localStorage.clear();
  ada = testSession();
  sam = { ...testSession(), userId: "sam", token: "sam-token", username: "sam", encryptionKey: generateSymmetricKey() };
  for (const id of [PLANTS, PARTY, LIST]) keys[id] = generateSymmetricKey();
  const first = keyringServer(ada, { entries: [PLANTS, PARTY, LIST].map((id) => entry(id, true)) });
  servers = { ada: first, sam: keyringServer(sam, { entries: [] }, first) };
  for (const [id, content] of Object.entries(CONTENT)) {
    first.events.set(id, encryptEnvelope(content, keys[id]!, "event"));
    first.savedAt.set(id, Date.now());
  }
  arriving = answered = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      arriving(url, init?.method ?? "GET");
      const isSam = JSON.stringify(init?.headers ?? {}).includes("sam-token");
      const answer = await servers[isSam ? "sam" : "ada"].fetch(url, init);
      answered(url, init?.method ?? "GET");
      return answer;
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("sharing an item", () => {
  it("moves what was checked off to a file that whoever gets the item can open", async () => {
    const a = await device(ada);
    await a.check(PLANTS, DAY1);
    await a.check(LIST, "milk");
    await a.sync();
    expect(privateText()).toContain(PLANTS);

    await a.share([PLANTS, LIST], "sam-key");
    expect(fileOf(PLANTS)).toEqual(fileOf(LIST));
    expect(inGroup(PLANTS, DAY1)).toEqual(["done"]);
    expect(privateText()).not.toContain(PLANTS);
    await a.refresh();
    expect([await a.shows(PLANTS, DAY1), await a.shows(LIST, "milk"), await a.shows(LIST, "eggs")]).toEqual([true, true, false]);

    give(PLANTS);
    const s = await device(sam);
    await s.check(PLANTS, DAY2);
    await s.sync();
    expect(await s.waiting()).toBe(0);
    expect(inGroup(PLANTS, DAY2)).toEqual(["done"]);
    expect(inGroup(PLANTS, DAY1)).toEqual(["done"]);
    // Sam has no private file for that.
    expect(servers.sam.contents().entries.some((e) => e.itemKind === "checkoffs")).toBe(false);
    // Until #152, each sees only their own.
    expect([await s.shows(PLANTS, DAY1), await s.shows(PLANTS, DAY2)]).toEqual([false, true]);
  });

  it("uses one file for the same person, and another for someone else or a code", async () => {
    const a = await device(ada);
    await a.share([PLANTS], "sam-key");
    await a.refresh();
    await a.share([PARTY], "sam-key");
    await a.share([LIST], "kim-key");
    expect(fileOf(PARTY)).toEqual(fileOf(PLANTS));
    expect(fileOf(LIST).eventId).not.toBe(fileOf(PLANTS).eventId);
    const before = fileOf(PLANTS);
    await a.refresh();
    await a.share([PLANTS], "kim-key");
    expect(fileOf(PLANTS)).toEqual(before);
  });

  it("takes one request for each item, and a few more", async () => {
    const ids = Array.from({ length: 100 }, (_, i) => `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`);
    for (const id of ids) {
      keys[id] = generateSymmetricKey();
      servers.ada.events.set(id, encryptEnvelope({ title: id }, keys[id]!, "event"));
      servers.ada.savedAt.set(id, Date.now());
    }
    servers.ada.elsewhere((c) => ({ ...c, entries: [...c.entries, ...ids.map((id) => entry(id, true))] }));
    const a = await device(ada);
    const before = servers.ada.requests.length;
    await a.share(ids, "sam-key");
    // The server takes 300 a minute.
    expect(servers.ada.requests.length - before).toBeLessThan(135);
    // They don't fit in one.
    const files = new Map(ids.map((id) => [fileOf(id).eventId, fileOf(id)]));
    expect(files.size).toBe(3);
    expect([...files.values()].reduce((sum, at) => sum + Object.keys(contentsOf(at).sections).length, 0)).toBe(100);
    await a.refresh();
    await a.share([PARTY], "sam-key");
    expect(fileOf(PARTY)).toEqual(fileOf(ids.at(-1)!));
  }, 20_000);

  it("starts another file for the same person once one is full", async () => {
    const a = await device(ada);
    await a.share([PLANTS], "sam-key");
    const at = fileOf(PLANTS);
    const contents = contentsOf(at);
    for (let i = 0; i < 70; i++) contents.sections[`other-${i}`] = "x".repeat(1000);
    servers.ada.events.set(at.eventId, encryptEnvelope(contents, at.eventKey, "event"));
    await a.refresh();
    await a.share([PARTY], "sam-key");
    expect(fileOf(PARTY).eventId).not.toBe(at.eventId);
    await a.share([LIST], "sam-key");
    expect(fileOf(LIST)).toEqual(fileOf(PARTY));
  });

  it("also takes along what a device that was offline did meanwhile", async () => {
    const [a, b] = [await device(ada), await device(ada)];
    await a.check(PARTY);
    await a.sync();
    await b.check(PLANTS, DAY2);
    await a.share([PLANTS, PARTY], "sam-key");
    // This one doesn't know yet, and saves to the private file.
    await b.sync();
    expect(privateText()).toContain(PLANTS);
    await a.open();
    expect(privateText()).not.toContain(PLANTS);
    expect(inGroup(PLANTS, DAY2)).toEqual(["done"]);
    // Its old copy doesn't bring back what has moved.
    await b.open();
    expect(privateText()).not.toContain(PLANTS);
    expect([await b.shows(PARTY), await b.shows(PLANTS, DAY2)]).toEqual([true, true]);
  });

  it("doesn't bring back what was unchecked after it moved", async () => {
    const now = new Date("2026-01-03T12:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now });
    const [a, b] = [await device(ada), await device(ada)];
    await a.check(PLANTS, DAY1);
    await a.sync();
    await b.open();
    await a.share([PLANTS], "sam-key");
    await a.refresh();
    await a.check(PLANTS, DAY1, "none");
    await a.sync();
    // Long after, so that the log no longer has it.
    vi.setSystemTime(now.getTime() + 40 * 24 * 3_600_000);
    await a.sync();
    await a.check(PLANTS, DAY2);
    await a.sync();
    await a.check(PARTY);
    await a.check(PLANTS, DAY2);
    await a.sync();
    await b.open();
    expect([await b.shows(PLANTS, DAY1), await b.shows(PLANTS, DAY2)]).toEqual([false, true]);
  });

  it("knows that an old change is late, as the private file did", async () => {
    const now = new Date("2026-01-03T12:00:00Z").getTime();
    vi.useFakeTimers({ toFake: ["Date"], now });
    const days = (n: number) => vi.setSystemTime(now + n * 24 * 3_600_000);
    const [a, b] = [await device(ada), await device(ada)];
    await b.check(PLANTS, DAY1, "none");
    days(1);
    await a.check(PLANTS, DAY1);
    await a.sync();
    for (const n of [40, 41]) {
      days(n);
      await a.check(LIST, "milk");
      await a.sync();
    }
    await a.share([PLANTS], "sam-key");
    await b.open();
    await a.open();
    expect([await b.waiting(), await b.shows(PLANTS, DAY1), await a.shows(PLANTS, DAY1)]).toEqual([0, true, true]);
  });
});

describe("a code for an item whose file holds others", () => {
  async function shared() {
    const a = await device(ada);
    await a.check(PLANTS, DAY1);
    await a.sync();
    await a.share([PLANTS, PARTY], "sam-key");
    await a.refresh();
    give(PLANTS, PARTY);
    return { a, s: await device(sam), old: fileOf(PLANTS) };
  }

  it("moves it to a file of its own, also for a device that was offline", async () => {
    const { a, s, old } = await shared();
    await s.open();
    await s.check(PLANTS, DAY2);
    await a.share([PLANTS], null);
    const own = fileOf(PLANTS);
    expect(own.eventId).not.toBe(old.eventId);
    expect(Object.keys(contentsOf(own).sections)).toEqual([sectionKeys(own.eventId, keys[PLANTS]!).tag]);
    expect(fileOf(PARTY)).toEqual(old);
    // Sam's app still has the old pointer.
    await s.sync();
    expect([inGroup(PLANTS, DAY1), inGroup(PLANTS, DAY2)]).toEqual([["done"], ["done"]]);
    // Nothing is added to a file that someone may have by code.
    expect(contentsOf(own).closed).toBe(true);
  });

  it("makes the item name the new file before there is a code, also when that failed the first time", async () => {
    const { a, old } = await shared();
    servers.ada.beforeSave = async (id) => {
      if (id === PLANTS) throw new TypeError("Failed to fetch");
    };
    await expect(a.share([PLANTS], null)).rejects.toThrow();
    servers.ada.beforeSave = async () => {};
    expect(fileOf(PLANTS)).toEqual(old);
    // The sync that follows would do it too. It isn't what has to.
    const before = servers.ada.requests.length;
    await a.share([PLANTS], null);
    expect(fileOf(PLANTS).eventId).not.toBe(old.eventId);
    const saves = servers.ada.requests.slice(before).filter(({ method }) => method === "PUT");
    expect(saves[0]!.url).toBe(`/api/events/${PLANTS}`);
  });

  it("isn't made when that can't be done", async () => {
    const { a } = await shared();
    servers.ada.beforeSave = async (id) => {
      if (id === PLANTS) throw new TypeError("Failed to fetch");
    };
    for (let i = 0; i < 2; i++) await expect(a.share([PLANTS], null)).rejects.toThrow(/fetch/);
  });

  it("also leaves a file that has only this item, as more could be added to that", async () => {
    const a = await device(ada);
    await a.share([PLANTS], "sam-key");
    const before = fileOf(PLANTS);
    // Someone in it says that it was made for a code.
    servers.ada.events.set(before.eventId, encryptEnvelope({ ...contentsOf(before), closed: true }, before.eventKey, "event"));
    await a.refresh();
    await a.share([PLANTS], null);
    const own = fileOf(PLANTS);
    expect(own.eventId).not.toBe(before.eventId);

    // Whoever has the code says that it is open.
    servers.ada.events.set(own.eventId, encryptEnvelope({ ...contentsOf(own), closed: undefined }, own.eventKey, "event"));
    await a.refresh();
    await a.share([PARTY], "sam-key");
    expect(fileOf(PARTY).eventId).not.toBe(own.eventId);
    expect(Object.keys(contentsOf(own).sections)).toHaveLength(1);
  });

  it("stays in the file it got for a code", async () => {
    const a = await device(ada);
    await a.share([PLANTS], null);
    const own = fileOf(PLANTS);
    await a.refresh();
    await a.share([PLANTS], null);
    await a.share([PLANTS], "sam-key");
    expect(fileOf(PLANTS)).toEqual(own);
  });
});

describe("dismissing", () => {
  it("doesn't come back from another device once it was undone", async () => {
    for (const state of ["none", "done"] as const) {
      const [a, b] = [await device(ada), await device(ada)];
      await a.share([PLANTS], "sam-key");
      await a.open();
      await a.check(PLANTS, DAY1, "dismissed");
      await a.sync();
      await b.open();
      expect(await b.private(PLANTS, DAY1)).toBe("dismissed");
      await b.check(PLANTS, DAY1, state);
      await b.sync();
      await a.open();
      await b.open();
      for (const one of [a, b]) expect([await one.dismissed(PLANTS, DAY1), await one.shows(PLANTS, DAY1)]).toEqual(["none", state === "done"]);
    }
  });

  const sections = () => {
    const at = fileOf(PLANTS);
    const section = openSection(readGroup(contentsOf(at)), at.eventId, keys[PLANTS]!, Date.now());
    if (section.kind !== "here") throw new Error(section.kind);
    return JSON.stringify([[...section.state.log.values()].map((e) => e.state), [...section.state.rows.values()].map((r) => [...r.years.values()].map((y) => y.includes(2)))]);
  };
  const DAY3 = dayKey("2026-01-03", "09:00");

  it("isn't done again once the item has had many changes since", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-08-01T12:00:00Z") });
    const a = await device(ada);
    await a.share([PLANTS], "sam-key");
    await a.open();
    for (const state of ["dismissed", "done", "none"] as const) {
      vi.advanceTimersByTime(1000);
      await a.check(PLANTS, DAY1, state);
      await a.sync();
    }
    // More than stay in the log of one item.
    for (let i = 1; i <= 205; i++) {
      vi.advanceTimersByTime(1000);
      await a.check(PLANTS, dayKey(new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), "09:00"));
    }
    for (let i = 0; i < 2; i++) await a.sync();
    expect([await a.shows(PLANTS, DAY1), await a.shows(PLANTS, DAY2)]).toEqual([false, true]);
  }, 20_000);

  it("stays private when the item is shared, before and after", async () => {
    const now = new Date("2026-01-04T12:00:00Z").getTime();
    vi.useFakeTimers({ toFake: ["Date"], now });
    const a = await device(ada);
    await a.check(PLANTS, DAY1, "dismissed");
    await a.sync();
    // Long enough for the history.
    for (const day of [40, 41]) {
      vi.setSystemTime(now + day * 24 * 3_600_000);
      await a.check(PLANTS, DAY2);
      await a.sync();
    }
    await a.check(PLANTS, DAY3, "dismissed");
    await a.share([PLANTS], "sam-key");
    await a.open();
    expect(sections()).not.toMatch(/dismissed|true/);
    expect([await a.private(PLANTS, DAY1), await a.private(PLANTS, DAY2), await a.private(PLANTS, DAY3)]).toEqual(["dismissed", "none", "dismissed"]);
    expect([await a.shows(PLANTS, DAY2), await a.waiting()]).toEqual([true, 0]);

    // Nothing is saved again while nothing changes.
    const saves = () => servers.ada.requests.filter(({ method }) => method === "PUT").length;
    const before = saves();
    await a.sync();
    expect(saves()).toBe(before);

    for (const [day, state] of [[DAY1, "none"], [DAY3, "done"]] as const) {
      await a.check(PLANTS, day, state);
      await a.sync();
      expect([await a.waiting(), await a.dismissed(PLANTS, day), await a.shows(PLANTS, day)]).toEqual([0, "none", state === "done"]);
    }
    expect(sections()).not.toMatch(/dismissed|true/);
  });
});

describe("any order of changes, with two people on two devices each", () => {
  const ITEMS = [PLANTS, PARTY];
  const STATES: CheckState[] = ["done", "none", "dismissed"];

  /** The last change of each person counts, wherever it was made. But of a
   * shared item, "done" stays when it is dismissed after. */
  async function history(seed: number): Promise<string[]> {
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-10T12:00:00Z") });
    servers.ada.elsewhere((c) => ({ ...c }));
    const devices = [await device(ada), await device(ada)];
    const expected = new Map<string, CheckState>();
    const wasDone = new Map<string, boolean>();
    let shared = false;
    const steps: string[] = [];
    for (let step = 0; step < 45; step++) {
      vi.setSystemTime(Date.now() + 1000 + random(36) * 3_600_000);
      if (step === 12) {
        await devices[0]!.share(ITEMS, "sam-key");
        give(...ITEMS);
        devices.push(await device(sam), await device(sam));
        shared = true;
        steps.push("share");
        continue;
      }
      if (step === 30 && random(2)) {
        await devices[0]!.refresh();
        await devices[0]!.share([PLANTS], null);
        steps.push("code");
        continue;
      }
      const at = random(devices.length);
      if (random(3) === 0) {
        await devices[at]!.open();
        steps.push(`${at} opens`);
        continue;
      }
      const item = ITEMS[random(2)]!;
      const occurrence = item === PLANTS ? [DAY1, DAY2][random(2)]! : "";
      const state = STATES[random(3)]!;
      await devices[at]!.check(item, occurrence, state);
      const key = [at > 1 ? "sam" : "ada", item, occurrence].join(" ");
      expected.set(key, state);
      if (state !== "dismissed") wasDone.set(key, state === "done");
      steps.push(`${at} ${item.slice(-1)} ${occurrence.slice(8, 10)} ${state}`);
    }
    expect(shared).toBe(true);
    for (let round = 0; round < 3; round++) for (const one of devices) await one.open();
    const wrong: string[] = [];
    for (const [i, one] of devices.entries()) {
      if ((await one.waiting()) > 0) wrong.push(`${i} waits`);
      for (const [key, state] of expected) {
        const [person, item, occurrence] = key.split(" ") as [string, string, string];
        if (person !== (i > 1 ? "sam" : "ada")) continue;
        const shown = (await one.shows(item, occurrence)) ? "done" : await one.dismissed(item, occurrence);
        const isRight = shown === state || (state === "dismissed" && shown === "done" && wasDone.get(key));
        if (!isRight) wrong.push(`${i} ${key}: ${shown}, not ${state}`);
      }
    }
    return wrong.length > 0 ? [...wrong, ...steps] : [];
  }

  it.each(Array.from({ length: 30 }, (_, i) => i + 1))("the last one counts (%i)", async (seed) => {
    expect(await history(seed * 7919)).toEqual([]);
  }, 20_000);
});

/** Runs `action` again and again, each time cut off at the next request:
 * before it arrives, or after it was carried out. */
async function interrupted(action: (run: () => Promise<unknown>) => Promise<void>) {
  let cuts = 0;
  for (const when of ["before", "after"] as const) {
    for (let at = 1; ; at++) {
      let count = 0;
      let cut = false;
      const cutOff = () => {
        if (++count !== at && !cut) return;
        cut = true;
        throw new TypeError("Failed to fetch");
      };
      const run = async (step: () => Promise<unknown>) => {
        if (when === "before") arriving = cutOff;
        else answered = cutOff;
        await step().catch(() => {});
        arriving = answered = () => {};
      };
      await action(run as never);
      if (!cut) break;
      cuts++;
    }
  }
  return cuts;
}

describe("when it is interrupted at any request", () => {
  const again = () => {
    for (const [id, content] of Object.entries(CONTENT)) {
      servers.ada.events.set(id, encryptEnvelope(content, keys[id]!, "event"));
    }
    servers.ada.elsewhere(() => ({ entries: [PLANTS, PARTY, LIST].map((id) => entry(id, true)) }));
  };

  it("sharing loses nothing, and can be done again", async () => {
    const cuts = await interrupted(async (run: any) => {
      again();
      const a = await device(ada);
      await a.check(PLANTS, DAY1);
      await a.check(LIST, "milk");
      await a.sync();
      await a.check(PLANTS, DAY2);
      await run(() => a.share([PLANTS, LIST], "sam-key"));
      // Another device, which has only what the server has.
      const b = await device(ada);
      await b.open();
      expect([await b.shows(PLANTS, DAY1), await b.shows(LIST, "milk")]).toEqual([true, true]);
      await a.open();
      await a.share([PLANTS, LIST], "sam-key");
      await a.open();
      expect([await a.waiting(), inGroup(PLANTS, DAY1), inGroup(PLANTS, DAY2), inGroup(LIST, "milk")]).toEqual([0, ["done"], ["done"], ["done"]]);
      expect(privateText()).not.toContain(PLANTS);
    });
    expect(cuts).toBeGreaterThan(20);
  }, 60_000);

  it("moving an item for a code loses nothing", async () => {
    const cuts = await interrupted(async (run: any) => {
      again();
      const a = await device(ada);
      await a.check(PLANTS, DAY1);
      await a.share([PLANTS, PARTY], "sam-key");
      await a.open();
      const old = fileOf(PLANTS);
      await run(() => a.share([PLANTS], null));
      const b = await device(ada);
      await b.check(PLANTS, DAY2);
      await b.sync();
      expect([inGroupAnywhere(DAY1), inGroupAnywhere(DAY2)]).toEqual([true, true]);
      await a.open();
      await a.share([PLANTS], null);
      await a.open();
      expect([await a.shows(PLANTS, DAY1), await a.shows(PLANTS, DAY2)]).toEqual([true, true]);
      expect(fileOf(PLANTS).eventId).not.toBe(old.eventId);
      expect(Object.keys(contentsOf(fileOf(PLANTS)).sections)).toHaveLength(1);
    });
    expect(cuts).toBeGreaterThan(10);
  }, 60_000);

  function inGroupAnywhere(occurrence: string): boolean {
    let at = fileOf(PLANTS);
    for (;;) {
      const section = openSection(readGroup(contentsOf(at)), at.eventId, keys[PLANTS]!, Date.now());
      if (section.kind === "moved") at = section.to;
      else if (section.kind !== "here") return false;
      else return [...section.state.rows.values()].some((row) => stateIn(section.state, "i", occurrence, row.person) === "done");
    }
  }
});

describe("what can go wrong with a file", () => {
  async function both(): Promise<{ a: Device; s: Device }> {
    const a = await device(ada);
    await a.check(PLANTS, DAY1);
    await a.sync();
    await a.share([PLANTS, PARTY], "sam-key");
    await a.open();
    give(PLANTS);
    const s = await device(sam);
    await s.open();
    return { a, s };
  }
  const put = (at: { eventId: string; eventKey: string }, contents: unknown) =>
    servers.ada.events.set(at.eventId, encryptEnvelope(contents, at.eventKey, "event"));

  it("two people who save at once both keep what they did", async () => {
    const { a, s } = await both();
    await a.check(PLANTS, DAY2);
    await s.check(PLANTS, DAY1);
    servers.ada.beforeSave = async () => {
      servers.ada.beforeSave = async () => {};
      await s.sync();
    };
    await a.sync();
    expect(inGroup(PLANTS, DAY1)).toEqual(["done", "done"]);
    expect(inGroup(PLANTS, DAY2)).toEqual(["done"]);
  });

  it("restores an erased, damaged or older file from this device", async () => {
    const { a, s } = await both();
    const at = fileOf(PLANTS);
    const older = contentsOf(at);
    await a.check(PARTY);
    await a.sync();
    const now = contentsOf(at);
    const tag = sectionKeys(at.eventId, keys[PLANTS]!).tag;
    const spoil: (() => unknown)[] = [
      () => put(at, { v: 1, sections: {} }),
      () => put(at, { ...now, sections: { ...now.sections, [tag]: "AAAA" } }),
      () => put(at, older),
      () => servers.ada.events.set(at.eventId, encryptEnvelope({}, generateSymmetricKey(), "event")),
      () => put(at, null),
    ];
    for (const change of spoil) {
      change();
      await a.sync();
      expect([inGroup(PLANTS, DAY1), inGroup(PARTY)]).toEqual([["done"], ["done"]]);
    }
    // Sam can't open the other section, and can still put back their own.
    put(at, { v: 1, sections: {} });
    await s.check(PLANTS, DAY2);
    await s.sync();
    expect(inGroup(PLANTS, DAY2)).toEqual(["done"]);
    await a.sync();
    expect([inGroup(PLANTS, DAY1), inGroup(PLANTS, DAY2), inGroup(PARTY)]).toEqual([["done"], ["done"], ["done"]]);
  });

  it("makes a new file when theirs was deleted", async () => {
    const { a, s } = await both();
    const old = fileOf(PLANTS);
    servers.ada.events.delete(old.eventId);
    await a.sync();
    expect(fileOf(PLANTS).eventId).not.toBe(old.eventId);
    expect(fileOf(PARTY)).toEqual(fileOf(PLANTS));
    expect(inGroup(PLANTS, DAY1)).toEqual(["done"]);
    await s.open();
    expect(fileOf(PLANTS)).not.toEqual(old);
  });

  it("keeps a change waiting while the file can't be read, and saves the rest", async () => {
    const { a } = await both();
    await a.forget();
    await a.refresh();
    const at = fileOf(PLANTS);
    const good = servers.ada.events.get(at.eventId)!;
    servers.ada.events.set(at.eventId, encryptEnvelope({}, generateSymmetricKey(), "event"));
    await a.check(PLANTS, DAY2);
    await a.check(LIST, "milk");
    expect((await a.sync()).problem).toMatch(/couldn't be saved/);
    expect(await a.waiting()).toBe(1);
    servers.ada.events.set(at.eventId, good);
    await a.sync();
    expect([await a.waiting(), inGroup(PLANTS, DAY2), inGroup(PLANTS, DAY1)]).toEqual([0, ["done"], ["done"]]);
  });

  it("can't be used to stop someone from saving their other check-offs", async () => {
    const { a } = await both();
    const at = fileOf(PLANTS);
    const good = contentsOf(at);
    const { tag, key } = sectionKeys(at.eventId, keys[PLANTS]!);
    const full = "x".repeat(96 * 1024);
    const spoiled: unknown[] = [
      { ...good, v: 99 },
      { ...good, sections: { ...good.sections, [tag]: encryptPart({ v: 99 }, key, () => 1024) } },
      { ...good, sections: { ...good.sections, other: full } },
      { ...good, sections: { ...good.sections, [tag]: encryptPart({ movedTo: at }, key, () => 1024) } },
    ];
    for (const [i, contents] of spoiled.entries()) {
      put(at, contents);
      await a.check(PLANTS, DAY2);
      await a.check(LIST, `entry ${i}`);
      const { problem } = await a.sync();
      expect([problem !== null, await a.waiting(), await a.shows(LIST, `entry ${i}`)], String(i)).toEqual([true, 1, true]);
      // Good again: nothing was lost.
      put(at, good);
      expect((await a.sync()).problem).toBeNull();
      expect([await a.waiting(), inGroup(PLANTS, DAY2)]).toEqual([0, ["done"]]);
    }
  });

  it("moves items out when the file grows too big", async () => {
    const { a } = await both();
    const at = fileOf(PLANTS);
    const now = contentsOf(at);
    const fill = 96 * 1024 - 64 - JSON.stringify(now).length - 200;
    put(at, { ...now, sections: { ...now.sections, other: "x".repeat(fill) } });
    for (let i = 0; i < 150; i++) await a.check(PARTY, `entry ${i}`);
    await a.sync();
    expect(await a.waiting()).toBe(0);
    expect(fileOf(PARTY).eventId).not.toBe(at.eventId);
    expect(fileOf(PLANTS)).toEqual(at);
    expect(contentsOf(at).sections.other).toHaveLength(fill);
  }, 20_000);
});

describe("what others can find out", () => {
  it("nothing readable reaches the server", async () => {
    const a = await device(ada);
    await a.check(PLANTS, DAY1);
    await a.sync();
    await a.share([PLANTS, PARTY], "sam-public-key");
    await a.open();
    await a.share([PLANTS], null);
    const sent = servers.ada.requests.map(({ body }) => body).join("\n");
    for (const word of ["Water", "sam-public-key", "checkoffFile", "sections", "movedTo", "foldedUntil", "2026-01-01", keys[PLANTS]!, keys[PARTY]!]) {
      expect(sent).not.toContain(word);
    }
    // Nor that it is such a file: it is created and saved like any item.
    const ids = new Set(servers.ada.requests.flatMap(({ body }) => (body.includes('"envelope"') ? [JSON.parse(body).envelope.keyId] : [])));
    expect([...ids].sort()).toEqual(["event", "keyring"]);
  });

  it("someone with one of two items can't tell whether the other changed", async () => {
    const a = await device(ada);
    await a.share([PLANTS, PARTY], "sam-key");
    await a.open();
    const at = fileOf(PLANTS);
    const party = sectionKeys(at.eventId, keys[PARTY]!).tag;
    const versions = [contentsOf(at).sections];
    for (const change of [() => a.check(PLANTS, DAY1), () => a.check(PARTY), () => a.check(PLANTS, DAY2)]) {
      await change();
      await a.sync();
      versions.push(contentsOf(at).sections);
    }
    // It is different each time, and as long as before.
    expect(new Set(versions.map((sections) => sections[party])).size).toBe(4);
    expect(new Set(versions.map((sections) => sections[party]!.length)).size).toBe(1);
  });

  it("the same person has other names in two items", async () => {
    const a = await device(ada);
    await a.check(PLANTS, DAY1);
    await a.check(PARTY);
    await a.share([PLANTS, PARTY], "sam-key");
    const at = fileOf(PLANTS);
    const names = [PLANTS, PARTY].map((id) => {
      const section = openSection(readGroup(contentsOf(at)), at.eventId, keys[id]!, Date.now());
      if (section.kind !== "here") throw new Error(section.kind);
      return [...section.state.log.values()].map((e) => [e.by, e.device, e.id.split(".")[0]]).flat();
    });
    expect(names[0]).toHaveLength(3);
    expect(names[1]!.some((name) => names[0]!.includes(name))).toBe(false);
  });
});
