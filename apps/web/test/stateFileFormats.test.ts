import { describe, expect, it } from "vitest";
import * as now from "../src/lib/stateFile.js";
import { dayKey, ME, readChange, saltFrom, timeKey, type Change, type CheckState } from "../src/lib/stateFile.js";
import { readable } from "./readable.js";
import * as first from "./stateFileV1.js";

/** Today's format against the first one (#253): the same answers, and files
 * and changes made with the first one still count. */

const DAY = 24 * 3_600_000;
const T0 = Date.UTC(2027, 0, 10, 12);
const STATES: CheckState[] = ["none", "done", "dismissed"];
const SALT = saltFrom("the file's key");
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

/** The same numbers every run, so that a failure can be repeated. */
function random(seed: number) {
  const next = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
  return { next, below: (n: number) => Math.floor(next() * n), pick: <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]! };
}

interface Saved {
  contents: Record<string, unknown>;
  savedAt: number;
}
interface Copy extends Saved {
  /** From which version on a device has seen it. */
  revision: number;
}

/** What stateFileSync.ts does, with either format. */
const formats = {
  first: {
    sync(server: Saved, copy: Copy | null, waiting: Change[]) {
      let file = first.readFile(json(server.contents), server.savedAt);
      if (copy) {
        const changes = (f: first.StateFile) => [...f.sections.values()].flatMap((s) => s.log.map((e) => e.change));
        const mine = first.readFile(json(copy.contents), copy.savedAt);
        if (mine.revision > file.revision) {
          first.applyChanges(mine, changes(file));
          file = mine;
        } else {
          const there = new Set(changes(file).map(({ id }) => id));
          first.applyChanges(file, changes(mine).filter(({ id, time }) => time > file.foldedUntil && !there.has(id)));
        }
      }
      first.applyChanges(file, waiting);
      first.fold(file);
      file.revision++;
      return json(first.writeFile(file));
    },
    open: ({ contents, savedAt }: Saved, waiting: Change[]) => {
      const file = first.readFile(json(contents), savedAt);
      first.applyChanges(file, waiting);
      return {
        state: (item: string, occurrence: string, person: string) => first.stateIn(file, item, occurrence, person),
        stamp: (at: number) => first.nextStamp(at, file, waiting),
        logged: [...file.sections.values()].flatMap((s) => s.log).length,
      };
    },
  },
  now: {
    sync(server: Saved, copy: Copy | null, waiting: Change[]) {
      let file = now.readFile(json(server.contents), server.savedAt, SALT);
      if (copy) {
        const mine = now.readFile(json(copy.contents), copy.savedAt, SALT);
        if (mine.revision > file.revision) {
          now.applyLogOf(mine, file, true);
          file = mine;
        } else now.applyLogOf(file, mine, false);
      }
      now.applyChanges(file, waiting);
      now.fold(file);
      file.revision++;
      return json(now.writeFile(file));
    },
    open: ({ contents, savedAt }: Saved, waiting: Change[]) => {
      const file = now.readFile(json(contents), savedAt, SALT);
      now.applyChanges(file, waiting);
      return {
        state: (item: string, occurrence: string, person: string) => now.stateIn(file, item, occurrence, person),
        stamp: (at: number) => now.nextStamp(at, file, waiting),
        logged: file.log.size,
      };
    },
  },
};

const items = ["a", "b"];
const occurrences = ["", "entry", dayKey("2027-01-05", "0"), dayKey("2026-12-31", "0.09:00"), timeKey(0, T0)];
const people = [ME, "p2"];
const places = items.flatMap((item) => occurrences.flatMap((occurrence) => people.map((person) => ({ item, occurrence, person }))));

/**
 * The same changes, saves and trouble with the first format, and with a
 * second run that starts using today's after `updateAt` steps. A device that
 * meets a newer file before is updated then, as the app asks for.
 */
function rounds(seed: number, steps: number, updateAt: number) {
  const { next, below, pick } = random(seed * 7919);
  let clock = T0;
  const start = { contents: json(first.writeFile(first.emptyFile())), savedAt: T0 };
  const device = (name: string, offset: number) => ({
    name, offset, awayUntil: 0, updated: false, waiting: [] as Change[],
    copies: { first: null as Copy | null, second: null as Copy | null },
  });
  const devices = [device("d0", 0), device("d1", 3 * 3_600_000), device("d2", -2 * DAY), device("d3", seed % 2 ? 9 * 365 * DAY : 0)];
  let server = { first: start, second: start };
  const older: (typeof server)[] = [];
  let compared = 0;
  const view = (d: (typeof devices)[number]) => {
    const one = formats.first.open(d.copies.first ?? start, d.waiting);
    const two = formats[d.updated ? "now" : "first"].open(d.copies.second ?? start, d.waiting);
    for (const { item, occurrence, person } of places) {
      compared++;
      expect(two.state(item, occurrence, person), `seed ${seed}: ${item} ${occurrence} ${person}`).toBe(one.state(item, occurrence, person));
    }
    // Nothing counts twice, or is missing.
    expect(two.logged, `seed ${seed}`).toBe(one.logged);
    return { one, two };
  };
  let conversions = 0;
  let saves = 0;
  for (let step = 0; step < steps; step++) {
    clock += 1 + below(DAY);
    const d = pick(devices);
    if (step >= updateAt && next() < 0.2) d.updated = true;
    const { one, two } = view(d);
    for (let n = below(3); n >= 0; n--) {
      const at = clock + d.offset + (next() < 0.1 ? below(40) * DAY : 0);
      const last = d.waiting.length > 0 ? formats.first.open(d.copies.first ?? start, d.waiting) : one;
      const stamp = last.stamp(at);
      if (last === one) expect(two.stamp(at)).toEqual(stamp);
      const id = d.updated ? now.changeId(d.name, stamp, below(65_536)) : `${d.name}.${below(1e9).toString(32)}`;
      const change = { id, ...pick(places), by: pick(people), state: pick(STATES), ...stamp, device: d.name };
      expect(readChange(json(change))).toEqual(change);
      d.waiting.push(change);
    }
    view(d);
    if (d.awayUntil > clock) continue;
    if (next() < 0.08) d.awayUntil = clock + next() * 60 * DAY;
    if (server.second.contents.v === 2) d.updated = true;
    saves++;
    if (d.updated && server.second.contents.v === 1) conversions++;
    const made = {
      first: { contents: formats.first.sync(server.first, d.copies.first, d.waiting), savedAt: clock },
      second: { contents: formats[d.updated ? "now" : "first"].sync(server.second, d.copies.second, d.waiting), savedAt: clock },
    };
    older.push(server);
    server = made;
    for (const run of ["first", "second"] as const) d.copies[run] = { ...made[run], revision: made[run].contents.revision as number };
    // Sometimes the answer is lost, and the same changes are sent again.
    if (next() < 0.85) d.waiting = [];
    view(d);
    // Now and then the server has an older version again.
    if (next() < 0.03) server = pick(older.slice(-4));
  }
  return { compared, conversions, saves };
}

describe("today's format", () => {
  it("gives the same answers as the first one", () => {
    let compared = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const run = rounds(seed, 150, 0);
      expect(run.saves).toBeGreaterThan(20);
      compared += run.compared;
    }
    expect(compared).toBeGreaterThan(50_000);
  }, 60_000);

  it("also when it takes over in the middle, with changes waiting in the old form", () => {
    let conversions = 0;
    for (let seed = 21; seed <= 30; seed++) {
      const some = rounds(seed, 150, 75).conversions;
      // More than one is after the server went back.
      expect(some).toBeGreaterThan(0);
      conversions += some;
    }
    expect(conversions).toBeGreaterThan(10);
  }, 60_000);
});

describe("a file in the first format", () => {
  const change = (id: string, state: CheckState, time: number, more: Partial<Change> = {}): Change => ({
    id, item: "a", occurrence: "", person: ME, by: ME, state, time, count: 0, device: "phone", ...more,
  });

  it("becomes today's when it is saved, and nothing is lost", () => {
    const old = first.emptyFile();
    old.clock = T0;
    old.revision = 7;
    const places = ["", "entry", dayKey("2024-12-31", "0"), dayKey("2026-02-03", "0.09:00"), timeKey(0, 5), dayKey("2027-02-30", "0")];
    // `i % 3` keeps "none" out of what is only in the history.
    first.applyChanges(old, places.flatMap((occurrence, i) => [
      change(`phone.a${i}`, STATES[1 + (i % 2)]!, T0 - 50 * DAY + i, { item: "old", occurrence }),
      change(`phone.b${i}`, STATES[i % 3]!, T0 - DAY + i, { item: "new", occurrence, person: "p2", by: "p3" }),
    ]));
    first.fold(old);
    const archive = { eventId: "e", viewToken: "v", editToken: "e", eventKey: "k", years: [2020], lists: false };
    old.archives = [archive];
    const file = now.readFile(json(first.writeFile(old)), T0, SALT);
    const saved = json(now.writeFile(file));
    expect(saved).toMatchObject({ v: 2, revision: 7, archives: [archive], foldedUntil: old.foldedUntil });
    expect(saved.sections).toBeUndefined();
    const read = now.readFile(saved, T0);
    for (const f of [file, read]) {
      places.forEach((occurrence, i) => {
        expect(now.stateIn(f, "old", occurrence), occurrence).toBe(STATES[1 + (i % 2)]);
        expect(now.stateIn(f, "new", occurrence, "p2"), occurrence).toBe(STATES[i % 3]);
      });
    }
    // Nobody knows from which year they are, so they count as the oldest.
    expect(read.once.map(({ year, codes }) => [year, codes.size])).toEqual([[null, 3]]);
    expect(readable(read).log[2]).toMatchObject({ id: "phone.b2", person: "p2", by: "p3", state: "dismissed" });
  });

  it("knows an unsaved change again, also one whose wrong time was corrected", () => {
    // Made with a clock that is a year ahead, and saved, but the answer was lost.
    const waiting = [change("phone.abc", "done", T0 + 365 * DAY), change("phone.abd", "done", T0 - 5, { item: "b" })];
    const old = first.readFile(json(first.writeFile(first.emptyFile())), T0);
    first.applyChanges(old, waiting);
    const server = json(first.writeFile(old));
    // Another device converts it and undoes both.
    const other = now.readFile(server, T0, SALT);
    const undone = ["a", "b"].map((item, i): Change => {
      const stamp = { time: T0 + 10 + i, count: 0 };
      return change(now.changeId("other", stamp, 7), "none", stamp.time, { item, device: "other" });
    });
    now.applyChanges(other, undone);
    const converted = json(now.writeFile(other));
    // Then the first one, updated by now, sends them again.
    const again = now.readFile(converted, T0 + 20, SALT);
    now.applyChanges(again, waiting);
    expect(again.log.size).toBe(4);
    for (const item of ["a", "b"]) expect(now.stateIn(again, item)).toBe("none");
  });
});

describe("a change in today's form", () => {
  it("is known again when its wrong time was corrected", () => {
    const stamp = { time: T0 + 365 * DAY, count: 3 };
    const sent: Change = { id: now.changeId("phone", stamp, 9), item: "a", occurrence: "", person: ME, by: ME, state: "done", ...stamp, device: "phone" };
    let file = now.emptyFile();
    now.applyChanges(file, [sent]);
    // Read and saved twice: each time it keeps what it was made with.
    for (const savedAt of [T0, T0 + 5]) file = now.readFile(json(now.writeFile(file)), savedAt);
    expect([...file.log.values()]).toMatchObject([{ id: sent.id, time: T0, count: 0 }]);
    now.applyChanges(file, [sent]);
    expect(file.log.size).toBe(1);
  });

  it("differs from one made in another tab at the same moment", () => {
    const stamp = { time: T0, count: 0 };
    expect(now.changeId("phone", stamp, 1)).not.toBe(now.changeId("phone", stamp, 2));
  });
});

describe("making room", () => {
  it("moves one-off items on by year, those from the first format first", () => {
    const old = first.emptyFile();
    old.clock = T0;
    const make = (item: string, time: number): Change => ({ id: `d.${item}`, item, occurrence: "", person: ME, by: ME, state: "done", time, count: 0, device: "d" });
    const some = (name: string) => Array.from({ length: 50 }, (_, i) => `${name}${i}`);
    first.applyChanges(old, some("before").map((item, i) => make(item, T0 - 90 * DAY + i)));
    first.fold(old);
    const file = now.readFile(json(first.writeFile(old)), T0, SALT);
    // Saved out of order, as by someone who was away.
    for (const [name, time] of [["late", T0 + 800 * DAY], ["early", T0 + 20 * DAY], ["middle", T0 + 400 * DAY]] as const) {
      now.applyChanges(file, some(name).map((item, i) => make(item, time + i)));
    }
    file.clock = T0 + 900 * DAY;
    now.fold(file);
    expect(file.once.map(({ year }) => year)).toEqual([null, 2027, 2028, 2029]);
    const size = now.fileSize(file);
    const moved = now.makeRoom(file, size - 1, size - 600)!;
    expect(moved.file.once.map(({ year }) => year)).toEqual([null, 2027]);
    expect(now.stateIn(file, "middle3")).toBe("done");
    expect(now.stateIn(file, "early3")).toBe("none");
    // Each older file is read with its own salt.
    const older = now.emptyFile(file.salt);
    expect(now.addHistory(older, moved)).toBe(true);
    expect(now.stateIn(file, "early3", "", ME, [older])).toBe("done");
    expect(now.addHistory(now.emptyFile(), moved)).toBe(false);
    const v1 = now.readFile(json(first.writeFile(old)), T0);
    expect(v1.salt).not.toBe(file.salt);
    expect(now.stateIn(file, "before3", "", ME, [v1])).toBe("done");
  });
});
