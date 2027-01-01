import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptEnvelope, encryptEnvelope, generateSymmetricKey } from "@schedule-app/crypto";
import { clearSession, type Session } from "../src/lib/session.js";
import { dayKey, MAX_FILE_BYTES, type Change, type CheckState } from "../src/lib/stateFile.js";
import { keyringServer } from "./keyringServer.js";
import { readable } from "./readable.js";
import * as first from "./stateFileV1.js";
import { testSession } from "./testSession.js";

const DAY = 24 * 3_600_000;
let session: Session;
let server: ReturnType<typeof keyringServer>;

/** A device: its own copy of the app, with its own storage. */
async function device() {
  vi.resetModules();
  const sync = await import("../src/lib/stateFileSync.js");
  const { stateIn, archivesFor } = await import("../src/lib/stateFile.js");
  const { clearEventCaches } = await import("../src/lib/eventCache.js");
  const { listEvents } = await import("../src/lib/events.js");
  let storage: Record<string, string> = { "schedule-app:session": JSON.stringify(session) };
  const swap = (next: Record<string, string>) => {
    const before = { ...localStorage };
    localStorage.clear();
    for (const [key, value] of Object.entries(next)) localStorage.setItem(key, value);
    return before;
  };
  /** Does something on this device. */
  async function on<T>(action: () => T | Promise<T>): Promise<T> {
    const others = swap(storage);
    try {
      return await action();
    } finally {
      storage = swap(others);
    }
  }
  return {
    on,
    check: (item: string, state: CheckState = "done", occurrence = "") =>
      on(() => void sync.addChange(session, sync.knownCheckoffs(session), { item, state, occurrence })),
    sync: () => on(() => sync.syncCheckoffs(session)),
    waiting: () => on(() => sync.waitingChanges(session).length),
    known: (item: string, occurrence = "") => on(() => stateIn(sync.knownCheckoffs(session), item, occurrence)),
    /** Also looks in older files. */
    full: (item: string, occurrence = "") =>
      on(async () => {
        const { file } = await sync.syncCheckoffs(session);
        return stateIn(file, item, occurrence, "me", await sync.readOlder(session, archivesFor(file, occurrence)));
      }),
    signOut: () => on(clearEventCaches),
    list: () => on(() => listEvents(session)),
    storage: () => storage,
  };
}

const pointers = () => server.contents().entries.filter((e) => e.itemKind === "checkoffs") as unknown as { file: { eventId: string; eventKey: string } }[];
const fileContents = () => {
  const { eventId, eventKey } = pointers()[0]!.file;
  return decryptEnvelope<any>(server.events.get(eventId)!, eventKey);
};
/** Runs once, at the next save of an event. */
const once = (when: "beforeSave" | "afterSave", action: () => unknown) => {
  server[when] = async () => {
    server[when] = async () => {};
    await action();
  };
};
const offline = () => {
  throw new TypeError("Failed to fetch");
};

beforeEach(() => {
  localStorage.clear();
  session = testSession();
  server = keyringServer(session);
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => server.fetch(url, init)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("saving check-offs", () => {
  it("makes the file on first use, and other devices read it", async () => {
    const [a, b] = [await device(), await device()];
    await a.check("x");
    expect(await a.known("x")).toBe("done");
    await a.sync();
    expect(await a.waiting()).toBe(0);
    expect(server.events.size).toBe(1);
    expect((await b.sync()).restored).toBe(false);
    expect(await b.known("x")).toBe("done");
    // Offline as well, and never as an event.
    expect(await a.known("x")).toBe("done");
    expect((await a.list()).events).toEqual([]);
    expect((await a.list()).unreadable).toEqual([]);
  });

  it("looks like an event to the server, and tells it nothing", async () => {
    const a = await device();
    await a.check("SECRET-ITEM");
    await a.sync();
    const [envelope] = server.events.values();
    expect(envelope!.keyId).toBe("event");
    expect(Object.keys(envelope!).sort()).toEqual(Object.keys(encryptEnvelope({}, generateSymmetricKey(), "event")).sort());
    expect(JSON.stringify(server.requests)).not.toMatch(/SECRET-ITEM|checkoffs|"me"/);
  });

  it("two devices that make the file at once end up with one, and lose nothing", async () => {
    const [a, b] = [await device(), await device()];
    await a.check("x");
    await b.check("y");
    server.beforeWrite = () => {};
    let raced = false;
    const plain = server.fetch;
    server.fetch = async (url, init) => {
      if (!raced && url === "/api/keyring" && init?.method === "PUT") {
        raced = true;
        await b.sync();
      }
      return plain(url, init);
    };
    await a.sync();
    expect(raced).toBe(true);
    expect(pointers()).toHaveLength(1);
    expect(server.events.size).toBe(1);
    expect(await b.full("x")).toBe("done");
    expect(await b.full("y")).toBe("done");
  });

  it("starts again when another device saves in between", async () => {
    const [a, b] = [await device(), await device()];
    await a.check("x");
    await a.sync();
    await a.check("x", "none");
    await b.check("y");
    once("beforeSave", () => b.sync());
    await a.sync();
    expect(await b.full("x")).toBe("none");
    expect(await b.full("y")).toBe("done");
    expect(fileContents().revision).toBe(3);
  });

  it("keeps everything waiting when it can't save, also if only the answer is lost", async () => {
    const a = await device();
    await a.check("x");
    await a.sync();
    await a.check("y");
    once("beforeSave", offline);
    await expect(a.sync()).rejects.toThrow(/fetch/);
    expect(await a.waiting()).toBe(1);
    expect(await a.known("y")).toBe("done");
    once("afterSave", offline);
    await expect(a.sync()).rejects.toThrow(/fetch/);
    expect(await a.waiting()).toBe(1);
    await a.sync();
    expect(await a.waiting()).toBe(0);
    expect(readable(fileContents()).log).toHaveLength(2);
  });

  it("gives up after a few tries, with everything still waiting", async () => {
    const [a, b] = [await device(), await device()];
    await a.check("x");
    await a.sync();
    await a.check("y");
    let n = 0;
    const again = async () => {
      server.beforeSave = async () => {};
      await b.check(`z${n++}`);
      await b.sync();
      server.beforeSave = again;
    };
    server.beforeSave = again;
    await expect(a.sync()).rejects.toThrow(/later/);
    expect(n).toBe(5);
    expect(await a.waiting()).toBe(1);
  });

  it("two tabs at once neither lose nor repeat a change", async () => {
    const [tab, other] = [await device(), await device()];
    // The same storage: both run inside one device.
    await tab.on(async () => {
      const [one, two] = [await fresh(), await fresh()];
      const file = one.knownCheckoffs(session);
      for (const [app, item] of [[one, "a"], [two, "b"], [one, "c"]] as const) app.addChange(session, file, { item, state: "done" });
      await Promise.all([one.syncCheckoffs(session), two.syncCheckoffs(session)]);
      two.addChange(session, file, { item: "d", state: "done" });
      await Promise.all([one.syncCheckoffs(session), two.syncCheckoffs(session)]);
      expect(one.waitingChanges(session)).toEqual([]);
    });
    for (const item of ["a", "b", "c", "d"]) expect(await other.full(item)).toBe("done");
    expect(readable(fileContents()).log).toHaveLength(4);
    async function fresh() {
      vi.resetModules();
      return import("../src/lib/stateFileSync.js");
    }
  });
});

describe("changes in the same millisecond", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 10) }));

  it("all count, also when what is on screen is older than the last save", async () => {
    const [a, b] = [await device(), await device()];
    const sync = await import("../src/lib/stateFileSync.js");
    await a.on(async () => {
      const shown = sync.knownCheckoffs(session);
      for (const state of ["done", "none", "done", "none"] as const) {
        sync.addChange(session, shown, { item: "x", state });
        await sync.syncCheckoffs(session);
      }
    });
    expect(readable(fileContents()).log).toHaveLength(4);
    expect(await b.full("x")).toBe("none");
  });

  it("from two tabs are told apart", async () => {
    const a = await device();
    const ids = await a.on(async () => {
      const made: string[] = [];
      for (const item of ["x", "y"]) {
        vi.resetModules();
        const tab = await import("../src/lib/stateFileSync.js");
        const { emptyFile } = await import("../src/lib/stateFile.js");
        made.push(tab.addChange(session, emptyFile(), { item, state: "done" }).id);
        // As if neither had seen the other's.
        tab.discardWaiting(session.userId);
      }
      return made;
    });
    expect(ids[0]!.split(".").slice(0, 3)).toEqual(ids[1]!.split(".").slice(0, 3));
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("a file in the first format is converted while another device has changes waiting", async () => {
    const [a, b] = [await device(), await device()];
    await a.check("first");
    await a.sync();
    await b.sync();
    const { eventId, eventKey } = pointers()[0]!.file;
    // As the version before left things: its file, its copies and what waits.
    const old = first.emptyFile();
    old.clock = Date.now();
    old.revision = 5;
    const change = (id: string, item: string, state: CheckState, time: number): Change => ({
      id: `phone123.${id}`, item, occurrence: "", person: "me", by: "me", state, time, count: 0, device: "phone123",
    });
    const unsaved = [change("aaaa", "x", "done", Date.now() + 300 * DAY), change("bbbb", "y", "done", Date.now() - 5)];
    first.applyChanges(old, [change("cccc", "kept", "done", Date.now() - 9), unsaved[0]!]);
    const contents = JSON.parse(JSON.stringify(first.writeFile(old)));
    server.events.set(eventId, encryptEnvelope(contents, eventKey, "event"));
    for (const d of [a, b]) {
      await d.on(() => localStorage.setItem(`schedule-app:event-cache:${session.userId}:checkoffs`, JSON.stringify({ eventId, savedAt: Date.now(), contents })));
    }
    await a.on(() => {
      for (const one of unsaved) {
        localStorage.setItem(`schedule-app:waiting:${session.userId}:${one.id}`, JSON.stringify(encryptEnvelope(one, session.encryptionKey, "waiting")));
      }
    });
    expect(await a.known("y")).toBe("done");
    vi.setSystemTime(Date.now() + 1000);
    await b.check("x", "none");
    await b.sync();
    expect(fileContents()).toMatchObject({ v: 2, revision: 6 });
    expect((await a.sync()).restored).toBe(false);
    expect(await a.waiting()).toBe(0);
    expect(readable(fileContents()).log).toHaveLength(4);
    for (const d of [a, b]) {
      expect(await d.full("x")).toBe("none");
      for (const item of ["y", "kept"]) expect(await d.full(item)).toBe("done");
    }
  });
});

describe("the waiting list", () => {
  it("can't be read without the account's key, and is only for that account", async () => {
    const a = await device();
    await a.check("SECRET-ITEM");
    const left = JSON.stringify(a.storage());
    expect(left).toContain("waiting");
    expect(left).not.toContain("SECRET-ITEM");
    // What signing out removes doesn't include it, and does include the copy.
    await a.check("SECRET-DAILY", "done", dayKey("2027-01-05", "09:00"));
    await a.sync();
    await a.check("SECRET-OTHER");
    expect(JSON.stringify(a.storage())).toContain("SECRET-DAILY");
    await a.signOut();
    expect(JSON.stringify(a.storage())).not.toContain("SECRET");
    const mine = session;
    session = { ...testSession(), userId: "someone-else" };
    expect(await a.waiting()).toBe(0);
    session = mine;
    expect(await a.waiting()).toBe(1);
    await a.sync();
    expect(await a.full("SECRET-OTHER")).toBe("done");
  });

  it("each account has its own name for this device, gone after signing out", async () => {
    const a = await device();
    await a.check("x");
    const names = () => Object.entries(a.storage()).filter(([key]) => key.endsWith(":device"));
    const mine = names();
    expect(mine).toHaveLength(1);
    const { addChange, knownCheckoffs } = await import("../src/lib/stateFileSync.js");
    const other = { ...session, userId: "someone-else" };
    await a.on(() => void addChange(other, knownCheckoffs(other), { item: "x", state: "done" }));
    expect(new Set(names().map(([, name]) => name)).size).toBe(2);
    await a.signOut();
    expect(names()).toEqual([]);
  });

  it("a save that ends after signing out leaves nothing readable behind", async () => {
    const a = await device();
    await a.check("SECRET-ITEM");
    once("afterSave", clearSession);
    await a.sync();
    expect(JSON.stringify(a.storage())).not.toContain("SECRET");
    expect(await (await device()).full("SECRET-ITEM")).toBe("done");
  });

  it("says so when the device can't keep a change", async () => {
    const a = await device();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await a.on(async () => {
      const sync = await import("../src/lib/stateFileSync.js");
      setItem.mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
      expect(() => sync.addChange(session, sync.knownCheckoffs(session), { item: "x", state: "done" })).toThrow(/nothing was changed/);
      setItem.mockRestore();
    });
    expect(await a.waiting()).toBe(0);
  });

  it("skips what is damaged, and keeps it", async () => {
    const a = await device();
    await a.check("x");
    const key = `schedule-app:waiting:${session.userId}:`;
    await a.on(() => {
      localStorage.setItem(`${key}bad`, "{");
      localStorage.setItem(`${key}odd`, JSON.stringify(encryptEnvelope({ item: 4 }, session.encryptionKey, "waiting")));
    });
    await a.sync();
    expect(await a.full("x")).toBe("done");
    expect(Object.keys(a.storage()).filter((k) => k.startsWith(key))).toEqual([`${key}bad`, `${key}odd`]);
  });
});

describe("a server that has lost something", () => {
  const save = async () => {
    const a = await device();
    await a.check("x");
    await a.sync();
    const [[id, old]] = [...server.events] as [[string, any]];
    await a.check("y");
    await a.sync();
    return { a, id, old };
  };

  it("an older version doesn't undo what this device knows", async () => {
    const { a, id, old } = await save();
    server.events.set(id, old);
    const b = await device();
    await b.check("z");
    await b.sync();
    expect((await a.sync()).restored).toBe(true);
    for (const item of ["x", "y", "z"]) expect(await b.full(item)).toBe("done");
    expect((await a.sync()).restored).toBe(false);
  });

  it("also when it is only noticed later, or nobody saved since", async () => {
    const { a, id, old } = await save();
    server.events.set(id, old);
    const b = await device();
    for (const item of ["z1", "z2", "z3"]) {
      await b.check(item);
      await b.sync();
    }
    expect((await a.sync()).restored).toBe(true);
    for (const item of ["x", "y", "z1", "z3"]) expect(await b.full(item)).toBe("done");

    server.events.set(id, old);
    expect((await a.sync()).restored).toBe(true);
    for (const item of ["y", "z3"]) expect(await b.full(item)).toBe("done");
  });

  it("a damaged version is replaced by this device's copy, and never by nothing", async () => {
    const { a, id } = await save();
    const damaged = encryptEnvelope({}, generateSymmetricKey(), "event");
    server.events.set(id, damaged);
    const b = await device();
    await b.check("z");
    await expect(b.sync()).rejects.toThrow(/can't be read/);
    expect(server.events.get(id)).toEqual(damaged);
    expect(await b.waiting()).toBe(1);
    expect((await a.sync()).restored).toBe(true);
    for (const item of ["x", "y", "z"]) expect(await b.full(item)).toBe("done");
  });

  it("a server clock that is far ahead for a while does no lasting harm", async () => {
    const [a, b] = [await device(), await device()];
    await a.check("x");
    server.now = () => Date.now() + 400 * DAY;
    await a.sync();
    await a.check("x", "none");
    await a.sync();
    await b.sync();
    server.now = () => Date.now();
    // Offline for a moment, and still not late.
    await b.check("y");
    await b.check("y", "none");
    await a.check("z");
    await a.sync();
    await b.sync();
    expect(fileContents().clock).toBeLessThan(Date.now() + DAY);
    expect(fileContents().foldedUntil).toBeUndefined();
    expect(await a.full("x")).toBe("none");
    expect(await a.full("y")).toBe("none");
    expect(await a.full("z")).toBe("done");
  });

  it("a missing file is made again from this device's copy", async () => {
    const { a, id } = await save();
    server.events.delete(id);
    const b = await device();
    await b.list();
    await a.sync();
    expect(pointers()).toHaveLength(1);
    for (const item of ["x", "y"]) expect(await b.full(item)).toBe("done");
  });

  it("a file from a newer version is left alone", async () => {
    const { a, id } = await save();
    const newer = encryptEnvelope({ v: 3 }, pointers()[0]!.file.eventKey, "event");
    server.events.set(id, newer);
    await a.check("z");
    await expect(a.sync()).rejects.toThrow(/newer version/);
    expect(server.events.get(id)).toEqual(newer);
    expect(await a.waiting()).toBe(1);
  });
});

describe("a full file", () => {
  const ALL_YEAR = btoa("\xff".repeat(45));
  /** Puts years of check-offs in the file, just too many. */
  async function fill() {
    const a = await device();
    await a.check("first");
    await a.sync();
    const { eventId, eventKey } = pointers()[0]!.file;
    const done = Object.fromEntries([2020, 2021, 2022, 2023, 2024].map((year) => [year, ALL_YEAR]));
    const contents = fileContents();
    contents.repeats = Array.from({ length: 260 }, (_, i) => ({ item: `daily${i}`, track: "09:00", done }));
    server.events.set(eventId, encryptEnvelope(contents, eventKey, "event"));
    return a;
  }
  const old = dayKey("2020-03-01", "09:00");

  it("moves its oldest years to another item, and still finds them", async () => {
    const a = await fill();
    await a.check("new");
    await a.sync();
    expect(JSON.stringify(fileContents()).length).toBeLessThanOrEqual(MAX_FILE_BYTES);
    expect(fileContents().archives).toHaveLength(1);
    expect(server.events.size).toBe(2);
    const b = await device();
    expect(await b.full("daily7", old)).toBe("done");
    expect(await b.full("new")).toBe("done");
    await b.check("daily7", "none", old);
    expect(await a.full("daily8", old)).toBe("done");
    expect(await b.full("daily7", old)).toBe("none");
    expect((await b.list()).events).toEqual([]);
  });

  it("moves history again and again: into a new older file that replaces the last, until that is full", async () => {
    const a = await fill();
    await a.check("new");
    await a.sync();
    const { eventId, eventKey } = pointers()[0]!.file;
    const ids = () => (fileContents().archives as { eventId: string }[]).map((archive) => archive.eventId);
    const years = [2020, 2021, 2022, 2023, 2024];
    let [replaced, started] = [0, 0];
    for (let year = 2019; year > 1990 && (!replaced || !started); year--) {
      // More years, as if it was in use for longer.
      const contents = fileContents();
      for (let i = 0; i < 130; i++) {
        const row = contents.repeats?.find(({ item }: { item: string }) => item === `daily${i}`);
        if (row) row.done = { ...row.done, [year]: ALL_YEAR };
        else (contents.repeats ??= []).push({ item: `daily${i}`, track: "09:00", done: { [year]: ALL_YEAR } });
      }
      server.events.set(eventId, encryptEnvelope(contents, eventKey, "event"));
      years.push(year);
      const before = ids();
      await a.check(`in ${year}`);
      await a.sync();
      expect(JSON.stringify(fileContents()).length).toBeLessThanOrEqual(MAX_FILE_BYTES);
      if (ids().length > before.length) started++;
      else if (ids().at(-1) !== before.at(-1)) replaced++;
      // The one that was replaced is gone, and every other one is there.
      expect([...server.events.keys()].sort()).toEqual([eventId, ...ids()].sort());
    }
    expect(replaced).toBeGreaterThan(0);
    expect(started).toBeGreaterThan(0);
    const b = await device();
    for (const year of years) {
      expect(await b.full("daily7", dayKey(`${year}-03-01`, "09:00")), String(year)).toBe("done");
    }
    for (const item of ["first", "new", "in 2019"]) expect(await b.full(item)).toBe("done");
  }, 20_000);

  it("loses nothing and leaves nothing behind when another device saves in between", async () => {
    const a = await fill();
    const b = await device();
    await b.sync();
    await a.check("new");
    once("beforeSave", async () => {
      await b.check("theirs");
      await b.sync();
    });
    await a.sync();
    expect(server.events.size).toBe(1 + fileContents().archives.length);
    for (const item of ["new", "theirs", "first"]) expect(await b.full(item)).toBe("done");
    expect(await b.full("daily7", old)).toBe("done");
  });

  it("keeps the older file when a save may have worked after all", async () => {
    const a = await fill();
    await a.check("new");
    const plain = server.fetch;
    server.fetch = async (url, init) => {
      const answer = await plain(url, init);
      if (init?.method !== "PUT" || !url.startsWith("/api/events/")) return answer;
      server.fetch = plain;
      return { ok: false, status: 502, json: async () => ({}) };
    };
    await expect(a.sync()).rejects.toThrow();
    expect(await a.full("daily7", old)).toBe("done");
    expect(await a.waiting()).toBe(0);
  });
});

it("several devices, offline for months and failing at random, end up the same", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 10) });
  let seed = 11;
  const next = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
  const pick = <T,>(from: readonly T[]) => from[Math.floor(next() * from.length)]!;
  const devices = [await device(), await device(), await device()];
  const away = [0, 0, 0];
  const items = ["a", "b", "c"];
  const days = ["", dayKey("2027-01-05", "09:00")];
  for (let step = 0; step < 250; step++) {
    vi.setSystemTime(Date.now() + next() * DAY);
    const i = Math.floor(next() * 3);
    await devices[i]!.check(pick(items), pick(["none", "done", "dismissed"]), pick(days));
    if (away[i]! > Date.now()) continue;
    if (next() < 0.05) away[i] = Date.now() + next() * 60 * DAY;
    const trouble = next();
    if (trouble < 0.1) once("beforeSave", offline);
    else if (trouble < 0.2) once("afterSave", offline);
    else if (trouble < 0.4) once("beforeSave", () => devices[(i + 1) % 3]!.sync());
    await devices[i]!.sync().catch(() => {});
  }
  server.beforeSave = server.afterSave = async () => {};
  for (const d of [...devices, ...devices]) await d.sync();
  const view = async (d: (typeof devices)[number]) =>
    Promise.all(items.flatMap((item) => days.map((day) => [item, day] as const)).map(async ([item, day]) => item + day)).then(async (keys) => {
      const states: string[] = [];
      for (const item of items) for (const day of days) states.push(await d.known(item, day));
      return keys.map((key, k) => `${key}: ${states[k]}`);
    });
  for (const d of devices) {
    expect(await d.waiting()).toBe(0);
    expect(await view(d)).toEqual(await view(devices[0]!));
  }
  // And the last word counts.
  await devices[1]!.check("a", "dismissed");
  for (const d of [devices[1]!, ...devices]) await d.sync();
  for (const d of devices) expect(await d.known("a")).toBe("dismissed");
}, 20_000);
