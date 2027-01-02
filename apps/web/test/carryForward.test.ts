import type { DueAfter } from "@schedule-app/shared";
import { describe, expect, it } from "vitest";
import type { EventContent, RecurrenceRule } from "@schedule-app/shared";
import { lookups, checkable, type DoneLookup, type Lookups } from "../src/lib/checkoffs.js";
import type { DecryptedEvent } from "../src/lib/events.js";
import { expandOccurrences } from "../src/lib/recurrence.js";
import { withHistory } from "../src/lib/mergeChanges.js";
import { applyChanges, emptyFile } from "../src/lib/stateFile.js";
import { countText, localDay, todaysList, type TodaysList } from "../src/lib/taskList.js";

// Local times. Wednesday 10 March 2027, noon.
const at = (text: string) => new Date(text);
const NOW = at("2027-03-10T12:00");
const FROM = at("2027-01-01T00:00");
const tzid = Intl.DateTimeFormat().resolvedOptions().timeZone;
const daily: RecurrenceRule = { freq: "DAILY", interval: 1, tzid };

const item = (start: string | undefined, more: Partial<DecryptedEvent> = {}): DecryptedEvent => ({
  id: "a",
  title: "Breakfast",
  canEdit: true,
  startTime: start && at(start).toISOString(),
  ...more,
});
function checked(...what: [DecryptedEvent, string?][]): DoneLookup {
  return settled("done", ...what).isDone;
}
function settled(state: "done" | "dismissed", ...what: [DecryptedEvent, string?][]): Lookups {
  const file = emptyFile();
  what.forEach(([event, start], i) => {
    const { eventId, occurrence } = checkable(event, start ? at(start) : undefined);
    applyChanges(file, [{ id: `d.${i}`, item: eventId, occurrence, person: "me", by: "me", state, time: i, count: 0, device: "d" }]);
  });
  return lookups({ file, older: [] }, () => {});
}
const list = (events: DecryptedEvent[], done = checked(), { now = NOW, from = FROM as Date | null } = {}) =>
  todaysList(events, localDay(now), now, from, done);
const two = (n: number) => String(n).padStart(2, "0");
const text = ({ tasks }: TodaysList) =>
  tasks.map(({ title, start, count, carried }) => {
    const when = `${two(start.getMonth() + 1)}-${two(start.getDate())} ${two(start.getHours())}:${two(start.getMinutes())}`;
    return `${when} ${title}${count ? ` ×${count}` : ""}${carried ? " (carried)" : ""}`;
  });

describe("what happens once", () => {
  it("stays until it is done, at the top", () => {
    const dentist = item("2027-03-07T09:00", { id: "b", title: "Dentist" });
    const events = [item("2027-03-10T08:00"), dentist];
    expect(text(list(events))).toEqual(["03-07 09:00 Dentist (carried)", "03-10 08:00 Breakfast"]);
    const done = list(events, checked([dentist]));
    expect(text(done)).toEqual(["03-10 08:00 Breakfast"]);
    expect(done.done.map((row) => row.title)).toEqual(["Dentist"]);
  });

  it("doesn't when it is from before, or while that isn't known", () => {
    const events = [item("2027-03-07T09:00")];
    expect(text(list(events, checked(), { from: at("2027-03-08T00:00") }))).toEqual([]);
    expect(text(list(events, checked(), { from: null }))).toEqual([]);
  });

  it("doesn't when this person can't check it off", () => {
    expect(text(list([item("2027-03-07T09:00", { canEdit: false })]))).toEqual([]);
  });

  it("with an end it is one of the past events, and not while it is going on", () => {
    const event = (id: string, start: string, end: string) => item(start, { id, endTime: at(end).toISOString() });
    const events = [
      event("a", "2027-03-07T09:00", "2027-03-07T10:00"),
      event("b", "2027-03-08T09:00", "2027-03-08T10:00"),
      event("c", "2027-03-09T09:00", "2027-03-11T10:00"),
    ];
    expect(list(events)).toMatchObject({ past: [{ eventId: "b" }, { eventId: "a" }], tasks: [{ eventId: "c" }] });
    expect(list(events, checked([events[0]!])).past).toHaveLength(1);
  });

  it("something continuous is there once, as before", () => {
    expect(text(list([item("2027-03-07T09:00", { continuous: true })]))).toEqual(["03-07 09:00 Breakfast"]);
  });
});

describe("what repeats", () => {
  const breakfast = item("2027-03-01T08:00", { recurrence: daily });

  it("has one copy, which says how many weren't done", () => {
    expect(text(list([breakfast], checked([breakfast, "2027-03-07T08:00"])))).toEqual(["03-10 08:00 Breakfast ×3"]);
    // Never done: since it began.
    expect(text(list([breakfast]))).toEqual(["03-10 08:00 Breakfast ×10"]);
    expect(text(list([breakfast], checked([breakfast, "2027-03-09T08:00"])))).toEqual(["03-10 08:00 Breakfast"]);
  });

  it("one check clears the count, today and tomorrow", () => {
    const done = checked([breakfast, "2027-03-10T08:00"]);
    expect(text(list([breakfast], done))).toEqual([]);
    expect(text(list([breakfast], done, { now: at("2027-03-11T12:00") }))).toEqual(["03-11 08:00 Breakfast"]);
  });

  it("stays when there is none today, until that one is done", () => {
    const weekly = item("2027-02-15T08:00", { recurrence: { freq: "WEEKLY", interval: 1, tzid } });
    expect(text(list([weekly]))).toEqual(["03-08 08:00 Breakfast ×4 (carried)"]);
    expect(text(list([weekly], checked([weekly, "2027-03-08T08:00"])))).toEqual([]);
    // Also once the repeat has ended.
    const ended = item("2027-03-01T08:00", { recurrence: { ...daily, until: at("2027-03-05T23:00").toISOString() } });
    expect(text(list([ended]))).toEqual(["03-05 08:00 Breakfast ×5 (carried)"]);
  });

  it("each time of the day counts by itself", () => {
    const teeth = item("2027-03-07T07:30", { recurrence: { ...daily, extraTimes: ["21:15"] } });
    const done = checked([teeth, "2027-03-09T07:30"], [teeth, "2027-03-07T21:15"]);
    expect(text(list([teeth], done))).toEqual(["03-10 07:30 Breakfast", "03-10 21:15 Breakfast ×3"]);
  });

  it("skipped ones don't count, and moved ones count where they are now", () => {
    const event = item("2027-03-07T08:00", {
      recurrence: daily,
      skippedOccurrences: [at("2027-03-08T08:00").toISOString()],
      occurrenceOverrides: [{ occurrence: at("2027-03-09T08:00").toISOString(), startTime: at("2027-03-12T08:00").toISOString() }],
    });
    // Only the 7th is left.
    expect(text(list([event]))).toEqual(["03-10 08:00 Breakfast ×2"]);
    const back = { ...event, occurrenceOverrides: [{ occurrence: at("2027-03-12T08:00").toISOString(), startTime: at("2027-03-09T10:00").toISOString() }] };
    expect(text(list([back]))).toEqual(["03-10 08:00 Breakfast ×4"]);
    // Moved to today, it is there twice, as it was asked.
    const both = { ...event, occurrenceOverrides: [{ occurrence: at("2027-03-09T08:00").toISOString(), startTime: at("2027-03-10T10:00").toISOString() }] };
    expect(text(list([both]))).toEqual(["03-10 08:00 Breakfast ×2", "03-10 10:00 Breakfast"]);
  });

  it("nothing counts from before, nor from before the repeat was changed", () => {
    expect(text(list([breakfast], checked(), { from: at("2027-03-09T00:00") }))).toEqual(["03-10 08:00 Breakfast ×2"]);
    const recurrence: RecurrenceRule = { ...daily, interval: 3 };
    const changed = { ...breakfast, ...withHistory({ recurrence }, breakfast, at("2027-03-08T12:00")) };
    expect(text(list([changed]))).toEqual(["03-10 08:00 Breakfast"]);
    expect(text(list([changed], checked(), { now: at("2027-03-13T12:00") }))).toEqual(["03-13 08:00 Breakfast ×2"]);
  });

  it("events with an end are one of the past events, unless one is on today", () => {
    const meeting = item("2027-03-01T08:00", { endTime: at("2027-03-01T09:00").toISOString(), recurrence: daily });
    expect(list([meeting])).toMatchObject({ past: [], tasks: [{ count: 10 }] });
    const weekly = { ...meeting, recurrence: { freq: "WEEKLY" as const, interval: 1, tzid, byDay: ["MO" as const], extraTimes: ["15:00"] } };
    expect(list([weekly])).toMatchObject({
      past: [{ count: 4, start: at("2027-03-08T15:00"), also: [at("2027-03-08T08:00")] }],
      tasks: [],
    });
  });

  it("someone who can't check it off gets no count", () => {
    expect(text(list([{ ...breakfast, canEdit: false }]))).toEqual(["03-10 08:00 Breakfast"]);
  });

  it("by the hour, counts from the start of today, in one row up to now", () => {
    const water = item("2027-03-09T06:00", { recurrence: { freq: "HOURLY", interval: 5 } });
    // 02:00, 07:00 and 12:00 have been, 17:00 and 22:00 haven't.
    expect(text(list([water]))).toEqual(["03-10 12:00 Breakfast ×3", "03-10 17:00 Breakfast", "03-10 22:00 Breakfast"]);
    const done = checked([water, "2027-03-10T07:00"]);
    expect(text(list([water], done))[0]).toBe("03-10 12:00 Breakfast");
    expect(list([water], done).done).toHaveLength(1);
    expect(text(list([water], checked([water, "2027-03-10T12:00"])))).toEqual(["03-10 17:00 Breakfast", "03-10 22:00 Breakfast"]);
  });

  it("stops counting at 99, and is quick for a series from years ago", () => {
    const old = item("1990-01-01T08:00", { recurrence: { ...daily, extraTimes: ["12:00", "18:00"] } });
    const from = at("1990-01-01T00:00");
    expect(list([old], checked(), { from }).tasks.map((row) => countText(row.count!))).toEqual(
      Array(3).fill({ short: "×99+", words: "more than 99 not done" })
    );
    // All skipped, or a repeat that ended long ago: it looks a long way back.
    const events = Array.from({ length: 50 }, (_, i) => ({ ...old, id: `e${i}` }));
    const timed = () => {
      const began = performance.now();
      list(events, checked(), { from });
      return performance.now() - began;
    };
    const [first, again] = [timed(), timed()];
    if (process.env.SIZES) console.log(`50 series: ${first.toFixed(1)} ms, then ${again.toFixed(1)} ms`);
    expect(first).toBeLessThan(4000);
    // As when something is checked off.
    expect(again).toBeLessThan(first / 2);
  });

  it("agrees with counting them one by one", () => {
    let state = 5;
    const random = (n: number) => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0) % n;
    const rules: RecurrenceRule[] = [
      daily,
      { ...daily, interval: 2 },
      { freq: "WEEKLY", interval: 1, tzid, byDay: ["MO", "WE", "SA"] },
      { freq: "WEEKLY", interval: 2, tzid },
      { freq: "MONTHLY", interval: 1, tzid },
    ];
    for (let i = 0; i < 60; i++) {
      const event = item("2027-01-02T08:00", { recurrence: rules[i % rules.length] });
      const all = expandOccurrences(event as EventContent & { startTime: string }, FROM, new Date(localDay(NOW).end.getTime() - 1));
      const last = random(all.length + 1);
      const doneAt = all[last]?.start;
      const done: DoneLookup = (_event, start) => start?.getTime() === doneAt?.getTime();
      const expected = all.slice(doneAt ? last + 1 : 0).length;
      const [row] = list([event], done).tasks;
      expect(row ? (row.count ?? 1) : 0, `${JSON.stringify(event.recurrence)} ${doneAt}`).toBe(expected);
    }
  });
});

describe("what was dismissed", () => {
  const list2 = (events: DecryptedEvent[], { isDone, isSettled }: Lookups, now = NOW) => todaysList(events, localDay(now), now, FROM, isDone, isSettled);
  it("is no longer asked about, and isn't done", () => {
    const post = item("2027-03-08T09:00");
    expect(text(list2([post], settled("dismissed")))).toEqual(["03-08 09:00 Breakfast (carried)"]);
    expect(list2([post], settled("dismissed", [post]))).toMatchObject({ tasks: [], past: [], done: [] });
    const party = item("2027-03-08T09:00", { endTime: at("2027-03-08T10:00").toISOString() });
    expect(list2([party], settled("dismissed", [party]))).toMatchObject({ tasks: [], past: [], done: [] });
  });

  it("clears what came before it, and later ones still show", () => {
    const weekly = item("2027-02-15T08:00", { recurrence: { freq: "WEEKLY", interval: 1, tzid } });
    const gone = settled("dismissed", [weekly, "2027-03-08T08:00"]);
    expect(text(list2([weekly], gone))).toEqual([]);
    expect(text(list2([weekly], gone, at("2027-03-15T12:00")))).toEqual(["03-15 08:00 Breakfast"]);
    expect(text(list2([weekly], gone, at("2027-03-16T12:00")))).toEqual(["03-15 08:00 Breakfast (carried)"]);
  });

  it("doesn't hide what is on today", () => {
    const today = item("2027-03-10T08:00");
    expect(text(list2([today], settled("dismissed", [today])))).toEqual(["03-10 08:00 Breakfast"]);
  });

  it("past events that can only be viewed are asked about, but not tasks", () => {
    const event = { endTime: at("2027-03-08T10:00").toISOString(), canEdit: false };
    expect(list([item("2027-03-08T09:00", event)])).toMatchObject({ past: [{ mayCheck: false }], tasks: [] });
    const weekly = item("2027-03-01T09:00", { endTime: at("2027-03-01T10:00").toISOString(), canEdit: false, recurrence: { freq: "WEEKLY", interval: 1, tzid } });
    expect(list([weekly])).toMatchObject({ past: [{ count: 2 }], tasks: [] });
    const everyDay = { ...weekly, recurrence: daily };
    expect(text(list([everyDay]))).toEqual(["03-10 09:00 Breakfast"]);
  });
});

describe("deadlines of what repeats", () => {
  // Mondays. NOW is Wednesday 10 March.
  const weekly = (dueAfter: DueAfter, more: Partial<DecryptedEvent> = {}) =>
    item("2027-03-01T08:00", { recurrence: { freq: "WEEKLY", interval: 1, tzid }, dueAfter, ...more });
  it("is that of the occurrence", () => {
    const plants = weekly({ days: 2 });
    const first = [plants, "2027-03-01T08:00"] as [DecryptedEvent, string];
    expect(list([plants], checked(first)).tasks).toMatchObject([{ deadline: "2027-03-10", near: "today", carried: true }]);
    const today = list([plants], checked([plants, "2027-03-08T08:00"]), { now: at("2027-03-15T12:00") }).tasks;
    expect(today).toMatchObject([{ deadline: "2027-03-17", near: "week" }]);
  });

  it("is the first one that isn't met, when there are several", () => {
    const report = weekly({ days: 10 });
    const row = list([report]).tasks[0]!;
    expect(row).toMatchObject({ count: 2, deadline: "2027-03-11", near: "tomorrow" });
    // With one today as well.
    expect(list([report], checked(), { now: at("2027-03-15T12:00") }).tasks).toMatchObject([{ count: 3, deadline: "2027-03-11", near: "overdue" }]);
  });

  it("goes along with an occurrence that is moved", () => {
    const moved = weekly({ days: 2 }, { occurrenceOverrides: [{ occurrence: at("2027-03-08T08:00").toISOString(), startTime: at("2027-03-09T08:00").toISOString() }] });
    expect(list([moved], checked([moved, "2027-03-01T08:00"])).tasks).toMatchObject([{ deadline: "2027-03-11" }]);
  });

  it("due soon, an event with an end is a task instead of a past event", () => {
    const end = { endTime: at("2027-03-01T09:00").toISOString() };
    expect(list([weekly({ days: 10 }, end)])).toMatchObject({ tasks: [{ near: "tomorrow" }], past: [] });
    expect(list([weekly({ days: 30 }, end)])).toMatchObject({ tasks: [], past: [{ count: 2, near: "later" }] });
  });
});
