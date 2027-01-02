import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventContent, RecurrenceRule } from "@schedule-app/shared";
import { EventContentSchema } from "@schedule-app/shared";
import { withHistory } from "../src/lib/mergeChanges.js";
import { historyFollowing, occurrenceKey } from "../src/lib/occurrenceKeys.js";
import { expandOccurrences, exceptionsFollowingStart, followStart, hasOccurrence, type SeriesFields } from "../src/lib/recurrence.js";
import { hasExtraTimes, movingStart } from "../src/lib/seriesTimes.js";
import { applyTimelineChange, occurrenceTimes } from "../src/lib/timelineInteraction.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// The clock changes of 2027 in London and New York are still to come: should
// the rules there change, take a past year.
const NOW = new Date("2027-03-10T15:00:00Z");
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => void vi.useRealTimers());

const zone = "Europe/London";
const daily = (more: Partial<RecurrenceRule> = {}): RecurrenceRule => ({ freq: "DAILY", interval: 1, tzid: zone, ...more });
const event = (startTime: string, recurrence: RecurrenceRule, more: Partial<SeriesFields> = {}): SeriesFields => ({
  startTime,
  recurrence,
  ...more,
});
const later = (iso: string, ms: number) => new Date(new Date(iso).getTime() + ms).toISOString();
/** Moved on the timeline, as a whole or by one of its times. */
function move(series: SeriesFields, ms: number, grabbed?: Date): SeriesFields {
  const times = grabbed ? occurrenceTimes(series, grabbed) : series;
  const change = {
    startTime: later(times.startTime, ms),
    endTime: times.endTime && later(times.endTime, ms),
    ...(grabbed && { grabbed: grabbed.toISOString() }),
  };
  return applyTimelineChange(series, change, null);
}
/** Changed in the details. */
const change = (series: SeriesFields, changes: Partial<EventContent>, now = NOW) =>
  ({ ...series, ...withHistory(changes, { title: "x", ...series }, now) }) as SeriesFields;
const starts = (series: SeriesFields, from: string, to: string) =>
  expandOccurrences(series, new Date(from), new Date(to)).map((o) => o.recurrenceId);
const key = (series: SeriesFields, iso: string) => occurrenceKey(series, new Date(iso));

describe("the name of an occurrence", () => {
  it("is its day on the series' own clock", () => {
    // 00:30 in London, in summer, is 23:30 the day before in UTC.
    const series = event("2027-01-01T00:30:00Z", daily());
    expect(key(series, "2027-01-02T00:30:00.000Z")).toBe("2027-01-02@0");
    expect(key(series, "2027-07-01T23:30:00.000Z")).toBe("2027-07-02@0");
    expect(occurrenceKey({ startTime: "2027-01-01T00:30:00Z" }, NOW)).toBe("");
  });

  it("is the month or the year of a monthly or yearly repeat, and a time of an hourly one", () => {
    expect(key(event("2027-01-15T09:00:00Z", { freq: "MONTHLY", interval: 1, tzid: zone }), "2027-03-15T09:00:00Z")).toBe("2027-03-01@0");
    expect(key(event("2027-05-15T09:00:00Z", { freq: "YEARLY", interval: 1, tzid: zone }), "2029-05-15T08:00:00Z")).toBe("2029-01-01@0");
    // Twice a month needs its days.
    const twice = event("2027-01-01T09:00:00Z", { freq: "MONTHLY", interval: 1, tzid: zone, byMonthDay: [1, 15] });
    expect(key(twice, "2027-03-15T09:00:00Z")).toBe("2027-03-15@0");
    expect(key(event("2027-01-01T09:00:00Z", { freq: "HOURLY", interval: 1 }), "2027-01-01T11:00:00Z")).toMatch(/^0~/);
  });

  it("tells several times a day apart, also when the clocks skip one", () => {
    const series = event("2027-03-01T01:30:00Z", daily({ extraTimes: ["02:30", "21:15"] }));
    const keys = starts(series, "2027-03-27T00:00:00Z", "2027-03-30T00:00:00Z").map((o) => occurrenceKey(series, o));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[0]).toBe("2027-03-27@0.01:30");
  });

  it("is still a day of a year the file has room for", () => {
    const series = move(event("2027-01-01T09:00:00Z", { freq: "YEARLY", interval: 1, tzid: zone }), 0);
    expect(key({ ...series, history: [{ id: 0, unit: "year", from: 2027, moved: 5000 }] }, "2027-01-01T09:00:00Z")).toMatch(/^0~/);
  });
});

describe("moving", () => {
  it("another time of day keeps what was checked off, and needs no record", () => {
    const series = event("2027-03-01T09:00:00Z", daily());
    const moved = move(series, 5 * HOUR);
    expect(moved.history).toBeUndefined();
    expect(key(moved, "2027-03-05T14:00:00Z")).toBe(key(series, "2027-03-05T09:00:00Z"));
  });

  it("whole days take it along, and moving back puts it back", () => {
    const series = event("2027-03-01T09:00:00Z", daily());
    const moved = move(series, 3 * DAY);
    expect(key(moved, "2027-03-08T09:00:00Z")).toBe(key(series, "2027-03-05T09:00:00Z"));
    const back = move(moved, -3 * DAY);
    expect(key(back, "2027-03-05T09:00:00Z")).toBe(key(series, "2027-03-05T09:00:00Z"));
    expect(back.history).toBeUndefined();
  });

  it("a time that lands on another, and goes on, is still itself", () => {
    // As with the arrow keys, each step starting from what is saved.
    const series = event("2027-03-01T07:30:00Z", daily({ extraTimes: ["08:00"] }));
    const at = new Date("2027-03-05T07:30:00Z");
    expect(() => move(move(series, 0.5 * HOUR, at), 0.25 * HOUR, new Date("2027-03-05T08:00:00Z"))).not.toThrow();
    const past = move(series, 0.75 * HOUR, at);
    expect(key(past, "2027-03-05T08:15:00Z")).toBe(key(series, "2027-03-05T07:30:00Z"));
    expect(key(past, "2027-03-05T08:00:00Z")).toBe(key(series, "2027-03-05T08:00:00Z"));
  });

  it("one of several times past midnight moves only what belongs to it", () => {
    const series = event("2027-03-01T07:30:00Z", daily({ extraTimes: ["21:15"] }));
    const moved = move(series, 4 * HOUR, new Date("2027-03-05T21:15:00Z"));
    expect(key(moved, "2027-03-06T01:15:00Z")).toBe(key(series, "2027-03-05T21:15:00Z"));
    expect(key(moved, "2027-03-05T07:30:00Z")).toBe(key(series, "2027-03-05T07:30:00Z"));
    // Moved by nearly a day, it looks as if it had stayed on its day.
    const far = move(series, 22 * HOUR, new Date("2027-03-05T21:15:00Z"));
    expect(key(far, "2027-03-06T19:15:00Z")).toBe(key(series, "2027-03-05T21:15:00Z"));
  });

  it("two times that become one start again, and keep what came before", () => {
    const series = event("2027-03-01T07:30:00Z", daily({ extraTimes: ["21:15"] }));
    const moved = move(series, 13.75 * HOUR, new Date("2027-03-05T07:30:00Z"));
    expect(hasExtraTimes(moved)).toBe(false);
    expect(moved.history).toHaveLength(2);
    expect(key(moved, "2027-03-05T21:15:00Z")).toBe(key(series, "2027-03-05T21:15:00Z"));
  });

  it("a typed start among several times does the same", () => {
    const series = event("2027-03-01T07:30:00Z", daily({ extraTimes: ["21:15"] }));
    const fields = movingStart(series, { startTime: "2027-03-03T08:00:00.000Z" }, series.recurrence!)!;
    const moved = change(series, fields as Partial<EventContent>);
    expect(key(moved, "2027-03-07T08:00:00Z")).toBe(key(series, "2027-03-05T07:30:00Z"));
    expect(key(moved, "2027-03-07T21:15:00Z")).toBe(key(series, "2027-03-05T21:15:00Z"));
  });

  it("gaining a time zone keeps it, also where the day differs", () => {
    // 20:00 in New York is 01:00 the next day in UTC.
    const series = event("2027-01-02T01:00:00.000Z", { freq: "DAILY", interval: 1 });
    const zoned = change(series, { recurrence: { freq: "DAILY", interval: 1, tzid: "America/New_York" } });
    expect(zoned.history).toHaveLength(1);
    expect(key(zoned, "2027-01-09T01:00:00Z")).toBe(key(series, "2027-01-09T01:00:00Z"));
    const back = change(zoned, { recurrence: series.recurrence });
    expect(key(back, "2027-01-09T01:00:00Z")).toBe(key(series, "2027-01-09T01:00:00Z"));
  });
});

describe("changing the repeat", () => {
  const series = event("2027-03-01T09:00:00Z", daily());
  const weekly: RecurrenceRule = { freq: "WEEKLY", interval: 1, tzid: zone, byDay: ["MO", "WE"] };

  it("starts again from that moment, and still reads what came before", () => {
    const changed = change(series, { recurrence: weekly });
    expect(changed.history).toMatchObject([{ id: 0 }, { id: 1, since: NOW.toISOString() }]);
    // Earlier today counts as before.
    expect(key(changed, "2027-03-10T09:00:00Z")).toBe(key(series, "2027-03-10T09:00:00Z"));
    expect(key(changed, "2027-03-15T09:00:00Z")).toBe("2027-03-15@1");
    // Moved afterwards, all of it goes along.
    const moved = move(changed, 2 * DAY);
    expect(key(moved, "2027-03-05T09:00:00Z")).toBe(key(series, "2027-03-03T09:00:00Z"));
    expect(key(moved, "2027-03-17T09:00:00Z")).toBe("2027-03-15@1");
  });

  it("isn't a new end, or the same repeat again", () => {
    expect(change(series, { recurrence: daily({ until: "2028-01-01T00:00:00.000Z" }) }).history).toBeUndefined();
    expect(change(series, { recurrence: { tzid: zone, interval: 1, freq: "DAILY" } }).history).toBeUndefined();
  });

  it("another number of times a day does, and earlier ones keep their time", () => {
    const more = change(series, { recurrence: daily({ extraTimes: ["21:15"] }) });
    expect(more.history).toHaveLength(2);
    expect(key(more, "2027-03-09T09:00:00Z")).toBe(key(series, "2027-03-09T09:00:00Z"));
    const fewer = change(more, { recurrence: daily() }, new Date("2027-04-10T15:00:00Z"));
    expect(key(fewer, "2027-04-08T08:00:00Z")).toBe(key(more, "2027-04-08T08:00:00Z"));
    expect(key(fewer, "2027-03-09T09:00:00Z")).toBe(key(series, "2027-03-09T09:00:00Z"));
  });

  it("from every month to every day doesn't make a month of done days", () => {
    const monthly = event("2027-01-05T09:00:00Z", { freq: "MONTHLY", interval: 1, tzid: zone });
    const changed = change(monthly, { recurrence: daily() });
    const keys = starts(changed, "2027-02-01T00:00:00Z", "2027-02-28T23:00:00Z").map((o) => occurrenceKey(changed, o));
    expect(new Set(keys).size).toBe(28);
    expect(keys).not.toContain(key(monthly, "2027-02-05T09:00:00Z"));
  });

  it("what the old repeat didn't have isn't done because its neighbour is", () => {
    const more = change(series, { recurrence: daily({ extraTimes: ["18:15"] }) });
    expect(key(more, "2027-03-05T09:00:00Z")).toBe(key(series, "2027-03-05T09:00:00Z"));
    expect(key(more, "2027-03-05T18:15:00Z")).toBe("2027-03-05@1.18:15");

    const biweekly = event("2027-02-01T09:00:00Z", { freq: "WEEKLY", interval: 2, tzid: zone });
    for (const recurrence of [{ ...biweekly.recurrence!, interval: 1 }, daily()]) {
      const changed = change(biweekly, { recurrence });
      expect(key(changed, "2027-02-15T09:00:00Z")).toBe(key(biweekly, "2027-02-15T09:00:00Z"));
      expect(key(changed, "2027-02-22T09:00:00Z")).toBe("2027-02-22@1");
    }
  });

  it("no two occurrences share a name, also from before a change", () => {
    const random = randomFrom(Number(process.env.SEED ?? 7));
    const rules: RecurrenceRule[] = [
      daily(),
      daily({ interval: 2 }),
      daily({ extraTimes: ["18:15"] }),
      daily({ extraTimes: ["12:00", "21:15"] }),
      { freq: "WEEKLY", interval: 1, tzid: zone },
      { freq: "WEEKLY", interval: 2, tzid: zone },
      { freq: "WEEKLY", interval: 2, tzid: zone, byDay: ["MO", "TH", "SU"] },
      { freq: "WEEKLY", interval: 3, tzid: zone, byDay: ["MO", "SA"], extraTimes: ["18:00"] },
      { freq: "MONTHLY", interval: 1, tzid: zone },
      { freq: "MONTHLY", interval: 1, tzid: zone, byMonthDay: [1, 15] },
      { freq: "YEARLY", interval: 1, tzid: zone },
      { freq: "HOURLY", interval: 7 },
    ];
    for (let i = 0; i < 150; i++) {
      let current = event("2027-01-04T10:30:00.000Z", rules[random(rules.length)]!);
      const steps: unknown[] = [current.recurrence];
      for (let step = 1; step <= 3; step++) {
        const now = new Date(NOW.getTime() + step * 20 * DAY);
        current = change(current, { recurrence: rules[random(rules.length)] }, now);
        steps.push(current.recurrence);
        if (random(2) && !hasExtraTimes(current)) current = move(current, (random(20) - 10) * DAY);
      }
      const all = starts(current, "2027-01-01T00:00:00Z", "2027-07-01T00:00:00Z");
      const names = new Map<string, string>();
      for (const start of all) {
        const name = occurrenceKey(current, start);
        expect(names.get(name), `${name} at ${start.toISOString()}: ${JSON.stringify({ steps, current })}`).toBeUndefined();
        names.set(name, start.toISOString());
      }
    }
    // About 2 s of work, and a busy machine needs more than the usual 5.
  }, 20_000);

  it("never uses a name twice, however often it changes", () => {
    let current = series;
    const names = new Set([key(current, "2027-12-06T09:00:00Z")]);
    for (let i = 1; i <= 15; i++) {
      current = change(current, { recurrence: i % 2 ? weekly : daily() }, new Date(NOW.getTime() + i * HOUR));
      names.add(key(current, "2027-12-06T09:00:00Z"));
    }
    expect(names.size).toBe(16);
    expect(current.history).toHaveLength(10);
    expect(EventContentSchema.safeParse({ title: "x", ...current }).success).toBe(true);
    // Also when it didn't repeat for a while.
    const once = change(current, { recurrence: undefined });
    names.add(key(change(once, { recurrence: daily() }), "2027-12-06T09:00:00Z"));
    expect(names.size).toBe(17);
  });

  it("counts from now when something begins to repeat", () => {
    const once = { startTime: "2027-03-01T09:00:00.000Z" };
    expect(change(once, { recurrence: daily() }).history).toMatchObject([{ id: 0, since: NOW.toISOString() }]);
  });
});

/** Repeatable random numbers. */
function randomFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

describe("a check-off stays with the occurrence that a skip would", () => {
  const rules: RecurrenceRule[] = [
    daily(),
    daily({ interval: 3 }),
    { freq: "DAILY", interval: 1 },
    daily({ extraTimes: ["12:00", "21:15"] }),
    daily({ interval: 2, extraTimes: ["21:15"] }),
    { freq: "WEEKLY", interval: 1, tzid: zone },
    { freq: "WEEKLY", interval: 1, tzid: zone, byDay: ["MO", "TH", "SU"] },
    { freq: "WEEKLY", interval: 2, tzid: zone, byDay: ["MO", "TH", "SU"] },
    { freq: "WEEKLY", interval: 3, tzid: zone, byDay: ["MO", "SA"], extraTimes: ["18:00"] },
    { freq: "MONTHLY", interval: 1, tzid: zone },
    { freq: "MONTHLY", interval: 2, tzid: zone },
    { freq: "MONTHLY", interval: 1, tzid: zone, byDay: ["MO"], bySetPos: [1] },
    { freq: "YEARLY", interval: 1, tzid: zone },
    { freq: "HOURLY", interval: 3 },
    { freq: "MINUTELY", interval: 45 },
  ];
  it.each(rules.map((rule) => [JSON.stringify(rule), rule] as const))("%s", (_name, rule) => {
    const random = randomFrom(Number(process.env.SEED ?? 7));
    let compared = 0;
    for (let i = 0; i < 60; i++) {
      // 1 March 2027 is a Monday.
      let series = event("2027-03-01T09:00:00.000Z", rule);
      const span = rule.freq === "YEARLY" ? 9 * 365 : rule.freq === "MONTHLY" ? 400 : rule.freq === "WEEKLY" ? 90 : 20;
      const all = starts(series, "2027-03-02T00:00:00Z", later("2027-03-02T00:00:00Z", span * DAY));
      const chosen = all[random(all.length)]!;
      const name = occurrenceKey(series, chosen);
      series = { ...series, skippedOccurrences: [chosen.toISOString()] };
      for (let step = 0; step < 3; step++) {
        const ms = (random(40) - 20) * DAY + (random(5) - 2) * HOUR;
        if (random(3) === 0 && !hasExtraTimes(series)) {
          // A new start typed in the details.
          const startTime = later(series.startTime, ms);
          const recurrence = followStart(series.recurrence!, new Date(series.startTime), new Date(startTime));
          const next = { ...series, startTime, recurrence, ...exceptionsFollowingStart(series, startTime, recurrence) };
          series = { ...next, history: historyFollowing(series, next, NOW) };
        } else {
          const near = starts({ ...series, skippedOccurrences: [] }, later(series.startTime, DAY), later(series.startTime, 60 * DAY));
          series = move(series, hasExtraTimes(series) && random(2) ? (random(40) - 20) * HOUR : ms, hasExtraTimes(series) ? near[random(near.length)] : undefined);
        }
      }
      // A move can add a skip of its own, or leave none.
      const skips = series.skippedOccurrences ?? [];
      const occurs = (iso: string) => hasOccurrence({ ...series, skippedOccurrences: [] }) && starts({ ...series, skippedOccurrences: [] }, iso, iso).some((o) => o.toISOString() === iso);
      const placed = skips.filter(occurs);
      if (placed.length === 0 || (series.history?.length ?? 0) > 1) continue;
      expect(placed.map((iso) => key(series, iso)), JSON.stringify({ chosen, series })).toContain(name);
      compared++;
    }
    expect(compared).toBeGreaterThan(20);
  });
});
