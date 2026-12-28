import { describe, expect, it } from "vitest";
import {
  addHistory, applyChanges, archivesFor, dayKey, emptyFile, fileSize, fold, LOG_MS, makeRoom, MAX_FILE_BYTES,
  MAX_LOG, ME, NewerFileError, nextStamp, readFile, stateIn, writeFile,
  type Archive, type Change, type CheckState, type StateFile,
} from "../src/lib/stateFile.js";

const DAY = 24 * 3_600_000;
const T0 = Date.UTC(2027, 0, 10, 12);
const STATES: CheckState[] = ["none", "done", "dismissed"];

let made = 0;
const change = (item: string, state: CheckState, time: number, more: Partial<Change> = {}): Change => ({
  id: `d.${++made}`, item, occurrence: "", person: ME, by: ME, state, time, count: 0, device: "d", ...more,
});
/** Saved, and read by another device. */
const stored = (file: StateFile, savedAt = file.clock): StateFile => readFile(JSON.parse(JSON.stringify(writeFile(file))), savedAt);
const fileAt = (time: number, ...changes: Change[]): StateFile => {
  const file = emptyFile();
  file.clock = time;
  applyChanges(file, changes);
  return file;
};
const archive = (years: number[], lists: boolean): Archive => ({ eventId: "a", viewToken: "v", editToken: "e", eventKey: "k", years, lists });

/** The same numbers every run, so that a failure can be repeated. */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, below: (n: number) => Math.floor(next() * n), pick: <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]! };
}

describe("the check-off file", () => {
  it("remembers three states for each person and occurrence, and who changed what", () => {
    const file = fileAt(T0, change("a", "done", T0), change("a", "dismissed", T0, { person: "p2", by: "p3", occurrence: dayKey("2027-01-09", "09:00") }));
    const read = stored(file);
    expect(stateIn(read, "a")).toBe("done");
    expect(stateIn(read, "a", dayKey("2027-01-09", "09:00"), "p2")).toBe("dismissed");
    expect(stateIn(read, "a", dayKey("2027-01-09", "09:00"))).toBe("none");
    expect(stateIn(read, "b")).toBe("none");
    expect([...read.sections.get("a")!.log].map((e) => e.change)).toEqual([...file.sections.get("a")!.log].map((e) => e.change));
  });

  it("lets the later change win, in whatever order they arrive, and however often", () => {
    const changes = [change("a", "done", T0 - 3), change("a", "none", T0 - 1), change("a", "dismissed", T0 - 2)];
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2, 1, 0, 0]]) {
      const file = fileAt(T0, ...order.map((i) => changes[i]!));
      expect(stateIn(file, "a")).toBe("none");
      expect(file.sections.get("a")!.log).toHaveLength(3);
    }
  });

  it("keeps the state when the log is folded, and drops what is empty", () => {
    const days = ["2026-01-01", "2026-12-31", "2028-02-29", "2028-12-31"];
    const changes = days.flatMap((date, i) => [
      change("daily", STATES[1 + (i % 2)]!, T0 - 40 * DAY + i, { occurrence: dayKey(date, "09:00") }),
      change("daily", "done", T0 - 40 * DAY + i, { occurrence: dayKey(date, "21:00"), person: "p2" }),
    ]);
    const file = fileAt(T0, ...changes, change("once", "done", T0 - 50 * DAY), change("undone", "done", T0 - 50 * DAY), change("undone", "none", T0 - 49 * DAY));
    fold(file);
    const read = stored(file);
    expect([...read.sections.values()].flatMap((s) => s.log)).toEqual([]);
    days.forEach((date, i) => {
      expect(stateIn(read, "daily", dayKey(date, "09:00"))).toBe(STATES[1 + (i % 2)]);
      expect(stateIn(read, "daily", dayKey(date, "21:00"), "p2")).toBe("done");
    });
    expect(stateIn(read, "daily", dayKey("2026-01-02", "09:00"))).toBe("none");
    expect(stateIn(read, "once")).toBe("done");
    expect([...read.sections.keys()]).toEqual(["daily", "once"]);
  });

  it("keeps odd dates in the list rather than under another day", () => {
    const odd = ["2027-02-30@09:00", "2027-13-01@09:00", "2027-01-01T09:00:00.000Z", "@", "2027-01-01@"];
    const file = fileAt(T0, ...odd.map((occurrence, i) => change("a", "done", T0 - LOG_MS - 10 + i, { occurrence })));
    fold(file);
    for (const occurrence of odd) expect(stateIn(stored(file), "a", occurrence)).toBe("done");
    expect(stateIn(file, "a", dayKey("2027-03-02", "09:00"))).toBe("none");
  });

  it("folds the oldest first when there are too many", () => {
    const file = fileAt(T0, ...Array.from({ length: MAX_LOG + 5 }, (_, i) => change(`i${i % 7}`, "done", T0 - 5000 + i, { occurrence: `o${i}` })));
    fold(file);
    const log = [...file.sections.values()].flatMap((s) => s.log.map((e) => e.change.time));
    expect(log).toHaveLength(MAX_LOG);
    expect(Math.min(...log)).toBe(T0 - 5000 + 5);
    for (let i = 0; i < MAX_LOG + 5; i++) expect(stateIn(file, `i${i % 7}`, `o${i}`)).toBe("done");
  });
});

describe("a change from a device that was away too long", () => {
  it.each<[CheckState, CheckState, CheckState]>([
    ["none", "done", "done"],
    ["dismissed", "done", "done"],
    ["done", "none", "done"],
    ["done", "dismissed", "done"],
    ["none", "dismissed", "dismissed"],
    ["dismissed", "none", "dismissed"],
  ])("%s, then a late %s: %s", (before, late, after) => {
    for (const occurrence of ["", dayKey("2026-11-20", "09:00")]) {
      const file = fileAt(T0, change("a", "done", T0 - 51 * DAY, { occurrence }), change("a", before, T0 - 40 * DAY, { occurrence }));
      fold(file);
      applyChanges(file, [change("a", late, T0 - 45 * DAY, { occurrence })]);
      expect(stateIn(stored(file), "a", occurrence)).toBe(after);
    }
  });

  it("doesn't undo a check-off that is in an older file", () => {
    for (const late of ["none", "dismissed"] as const) {
      const file = fileAt(T0, change("a", "done", T0 - 40 * DAY));
      fold(file);
      const moved = makeRoom(file, 90, 60)!;
      file.archives.push(archive(moved.years, moved.lists));
      const older = emptyFile();
      addHistory(older, moved);
      applyChanges(file, [change("a", late, T0 - 45 * DAY)]);
      fold(file);
      expect(stateIn(file, "a", "", ME, [older])).toBe("done");
    }
  });

  it("loses to a change whose time is still known", () => {
    const file = fileAt(T0, change("a", "dismissed", T0 - 40 * DAY), change("a", "none", T0 - DAY));
    fold(file);
    applyChanges(file, [change("a", "done", T0 - 45 * DAY)]);
    expect(stateIn(file, "a")).toBe("none");
  });
});

describe("a wrong clock", () => {
  it("in the future can't win forever", () => {
    const file = stored(fileAt(T0, change("a", "done", Date.UTC(2040, 0), { device: "z" }), change("b", "none", Date.UTC(2041, 0))), T0);
    const stamp = nextStamp(T0 + 5, file, []);
    applyChanges(file, [change("a", "none", stamp.time, { count: stamp.count })]);
    expect(stateIn(stored(file, T0 + 9), "a")).toBe("none");
    // Nor against someone who changed it later without having seen it.
    const unseen = stored(fileAt(T0, change("a", "done", Date.UTC(2040, 0))), T0);
    applyChanges(unseen, [change("a", "none", T0 + 5)]);
    expect(stateIn(unseen, "a")).toBe("none");
    // Two changes keep their order.
    const two = [change("a", "none", Date.UTC(2041, 0)), change("a", "done", Date.UTC(2040, 0))];
    for (const changes of [two, [...two].reverse()]) expect(stateIn(stored(fileAt(T0, ...changes), T0), "a")).toBe("none");
  });

  it("in the past can't undo what the person saw", () => {
    const file = fileAt(T0, change("a", "done", T0));
    const first = nextStamp(5, file, []);
    const second = nextStamp(5, file, [first]);
    applyChanges(file, [change("a", "none", second.time, { count: second.count }), change("a", "dismissed", first.time, { count: first.count })]);
    expect(stateIn(file, "a")).toBe("none");
  });

  it("far in the past, after everything was folded, still counts", () => {
    for (const slow of [0, 29, 31, 40, 3650]) {
      for (const occurrence of ["", dayKey("2027-01-05", "09:00")]) {
        let file = fileAt(T0, change("a", "done", T0, { occurrence }));
        for (const state of ["none", "done", "dismissed", "none"] as const) {
          file = stored(file, file.clock + 35 * DAY);
          fold(file);
          expect(file.sections.get("a")?.log ?? []).toEqual([]);
          const { time, count } = nextStamp(file.clock - slow * DAY, file, []);
          applyChanges(file, [change("a", state, time, { count, occurrence })]);
          fold(file);
          expect(stateIn(stored(file), "a", occurrence), `${slow} days slow`).toBe(state);
        }
      }
    }
  });

  it("of the server doesn't mix up the order", () => {
    let file = stored(fileAt(T0, change("a", "done", T0)), T0);
    for (const state of ["none", "dismissed", "none", "done"] as const) {
      const { time, count } = nextStamp(T0 + 1000, file, []);
      applyChanges(file, [change("a", state, time, { count })]);
      file = stored(file, 0);
      expect(stateIn(file, "a")).toBe(state);
    }
  });
});

describe("damaged and unknown contents", () => {
  it("are kept, and the rest works", () => {
    const later = { new: [1] };
    const contents = {
      v: 1, revision: 4, clock: T0, later,
      sections: [
        null, 7, { item: 5 },
        {
          item: "a", later,
          tracks: [{ t: "09:00", later, y: { 2026: "AQ==", 2025: "%%", x: 1 } }, { t: 4 }, null],
          list: [{ s: 1, later }, { o: "x", s: 9 }, "x"],
          log: [{ i: "1", d: "d", s: 2, t: T0, o: "y", later }, { i: "2", d: "d", s: 7, t: T0 }, { i: "3", d: "d", s: 1, t: "x" }],
        },
        { item: "a", again: true },
      ],
      archives: [{ ...archive([2025], false), later }, { eventId: 4 }],
    };
    const file = readFile(contents, T0);
    expect(stateIn(file, "a")).toBe("done");
    expect(stateIn(file, "a", "y")).toBe("dismissed");
    expect(stateIn(file, "a", dayKey("2026-01-01", "09:00"))).toBe("done");
    expect(stateIn(file, "a", dayKey("2025-01-01", "09:00"))).toBe("none");

    applyChanges(file, [change("b", "done", T0)]);
    const written = JSON.parse(JSON.stringify(writeFile(file)));
    expect(written).toMatchObject({ later, revision: 4, archives: contents.archives.map((a) => a) });
    const [a, b, ...odd] = written.sections;
    expect(b.item).toBe("b");
    expect(odd).toEqual([null, 7, { item: 5 }, { item: "a", again: true }]);
    expect(a.later).toEqual(later);
    expect(a.tracks).toEqual([{ t: "09:00", later, y: { 2025: "%%", 2026: "AQ==", x: 1 } }, { t: 4 }, null]);
    expect(a.list).toEqual([{ s: 1, later }, { o: "x", s: 9 }, "x"]);
    expect(a.log).toEqual([contents.sections[3]!.log![0], ...contents.sections[3]!.log!.slice(1)]);
  });

  it("reads anything without failing, except a newer format", () => {
    for (const contents of [null, undefined, 3, "x", [], {}, { sections: 4, archives: "x" }, { clock: -1, revision: "x", foldedUntil: {} }]) {
      expect(stateIn(readFile(contents, T0), "a")).toBe("none");
    }
    expect(() => readFile({ v: 2, sections: [] }, T0)).toThrow(NewerFileError);
  });
});

describe("a full file", () => {
  /** What an app with the older files at hand shows. */
  const shown = (file: StateFile, older: StateFile, item: string, occurrence = "") =>
    stateIn(file, item, occurrence, ME, archivesFor(file, occurrence).length > 0 ? [older] : []);

  it("moves the oldest history on, always fits, and forgets nothing", () => {
    const { pick, next } = random(7);
    let file = emptyFile();
    const older = emptyFile();
    const expected = new Map<string, CheckState>();
    let largest = 0;
    let moves = 0;
    // Four years of 15 daily items, and five new items a day.
    for (let day = 0; day < 4 * 365; day++) {
      const now = T0 + day * DAY;
      file.clock = now;
      const date = new Date(now).toISOString().slice(0, 10);
      const changes: Change[] = [];
      const set = (item: string, occurrence: string, state: CheckState) => {
        changes.push(change(item, state, now + changes.length, { occurrence, id: `${day}-${changes.length}` }));
        expected.set(`${item}|${occurrence}`, state);
      };
      for (let i = 0; i < 15; i++) if (next() < 0.9) set(`00000000-0000-4000-8000-0000000000${10 + i}`, dayKey(date, "09:00"), pick(["done", "dismissed"]));
      for (let i = 0; i < 5; i++) set(`00000000-0000-4000-9000-${String(day * 5 + i).padStart(12, "0")}`, "", "done");
      // Now and then, something old is changed after all.
      if (day > 10 && next() < 0.3) {
        const [item, occurrence] = pick([...expected.keys()].slice(-3000)).split("|") as [string, string];
        set(item, occurrence, pick(STATES));
      }
      applyChanges(file, changes);
      fold(file);
      const moved = makeRoom(file);
      if (moved) {
        moves++;
        addHistory(older, moved);
        file.archives = [archive([...new Set([...(file.archives[0]?.years ?? []), ...moved.years])], moved.lists || Boolean(file.archives[0]?.lists))];
      }
      if (day % 30 === 0 || moved) {
        largest = Math.max(largest, fileSize(file));
        file = stored(file);
      }
    }
    expect(largest).toBeLessThanOrEqual(MAX_FILE_BYTES);
    expect(moves).toBeGreaterThan(1);
    expect(moves).toBeLessThan(40);
    const wrong = [...expected].filter(([key, state]) => {
      const [item, occurrence] = key.split("|") as [string, string];
      return shown(file, older, item, occurrence) !== state;
    });
    expect(wrong).toEqual([]);
  }, 60_000);

  it("fits even when all of it is from this year", () => {
    const changes = Array.from({ length: 6000 }, (_, i) =>
      change(`00000000-0000-4000-8000-${String(i % 600).padStart(12, "0")}`, "done", T0 - 6000 + i, { occurrence: dayKey(`2027-01-${10 + Math.floor(i / 600)}`, `${"long name ".repeat(10)}`) })
    );
    const file = fileAt(T0, ...changes);
    const moved = makeRoom(file)!;
    expect(fileSize(file)).toBeLessThanOrEqual(MAX_FILE_BYTES);
    file.archives.push(archive(moved.years, moved.lists));
    const older = emptyFile();
    addHistory(older, moved);
    for (const { item, occurrence } of changes) expect(shown(file, older, item, occurrence)).toBe("done");
  });

  it("doesn't bring back a check-off that moved on before it was undone", () => {
    const file = fileAt(T0, change("a", "done", T0 - 60 * DAY));
    fold(file);
    // Enough to need all the room, so that the undoing is folded as well.
    applyChanges(file, [change("a", "none", T0 - 1), change("b", "done", T0)]);
    const moved = makeRoom(file, 200, 60)!;
    expect(moved.lists).toBe(true);
    file.archives.push(archive(moved.years, moved.lists));
    const older = emptyFile();
    addHistory(older, moved);
    expect(shown(file, older, "a")).toBe("none");
    expect(shown(file, older, "b")).toBe("done");
  });
});

describe("several devices, some of them away for months", () => {
  const items = ["a", "b", "c"];
  const occurrences = ["", dayKey("2027-01-05", "09:00"), dayKey("2027-01-06", "09:00")];

  function simulate(seed: number, { awayDays, clocks }: { awayDays: number; clocks: number[] }) {
    const { next, below, pick } = random(seed);
    let now = T0;
    let server = { contents: writeFile(emptyFile()) as unknown, savedAt: T0 };
    const truth = new Map<string, CheckState>();
    const devices = clocks.map((offset, i) => ({ name: `d${i}`, offset, waiting: [] as Change[], file: emptyFile(), awayUntil: 0 }));
    type Device = (typeof devices)[number];

    const sync = (device: Device) => {
      const file = readFile(JSON.parse(JSON.stringify(server.contents)), server.savedAt);
      applyChanges(file, device.waiting);
      fold(file);
      server = { contents: writeFile(file), savedAt: now };
      // Sometimes the answer is lost, and the same changes are sent again.
      if (next() < 0.9) device.waiting = [];
      device.file = readFile(JSON.parse(JSON.stringify(server.contents)), server.savedAt);
    };
    const act = (device: Device, item: string, occurrence: string, state: CheckState) => {
      const { time, count } = nextStamp(now + device.offset, device.file, device.waiting);
      device.waiting.push(change(item, state, time, { count, occurrence, device: device.name }));
      truth.set(`${item}|${occurrence}`, state);
    };
    for (let step = 0; step < 400; step++) {
      now += 1 + below(DAY / 2);
      const device = pick(devices);
      act(device, pick(items), pick(occurrences), pick(STATES));
      if (device.awayUntil > now) continue;
      if (next() < 0.1) device.awayUntil = now + next() * awayDays * DAY;
      else sync(device);
    }
    const finish = () => {
      for (const device of [...devices, ...devices]) {
        now += 1000;
        do sync(device);
        while (device.waiting.length > 0);
      }
      // All have read the newest.
      for (const device of devices) device.file = readFile(JSON.parse(JSON.stringify(server.contents)), server.savedAt);
    };
    const view = (device: Device) =>
      items.flatMap((item) => occurrences.map((o) => [`${item}|${o}`, stateIn(device.file, item, o)] as const));
    finish();
    return { devices, truth, view, act, finish, pick };
  }

  it("agree on the change that was really last, when none is away over 30 days", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { devices, truth, view } = simulate(seed, { awayDays: 25, clocks: [0, 0, 0, 0] });
      for (const device of devices) expect(Object.fromEntries(view(device)), `seed ${seed}`).toEqual(Object.fromEntries([...new Map(items.flatMap((i) => occurrences.map((o) => [`${i}|${o}`, truth.get(`${i}|${o}`) ?? "none"] as const)))]));
    }
  });

  it("end up the same with wrong clocks and months away, and then still take changes", () => {
    const clocks = [0, 13 * 365 * DAY, -30 * 365 * DAY, 3 * 3_600_000, -2 * DAY];
    for (let seed = 1; seed <= 12; seed++) {
      const { devices, view, act, finish, pick } = simulate(seed, { awayDays: 120, clocks });
      for (const device of devices) expect(view(device), `seed ${seed}`).toEqual(view(devices[0]!));
      // Whoever changes something now has seen everything, and so wins.
      const last = pick(devices);
      const wanted = items.flatMap((item) => occurrences.map((o) => [`${item}|${o}`, pick(STATES), item, o] as const));
      for (const [, state, item, o] of wanted) act(last, item, o, state);
      finish();
      for (const device of devices) expect(view(device), `seed ${seed}`).toEqual(wanted.map(([key, state]) => [key, state]));
    }
  });
});
