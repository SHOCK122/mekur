import { describe, expect, it } from "vitest";
import type { EventContent, RecurrenceRule, Weekday } from "@schedule-app/shared";
import {
  describeRecurrence,
  expandOccurrences,
  followStart,
  movedWithStart,
  startingOnChosenDay,
  weekdaysOf,
  withUnit,
  type SeriesFields,
} from "../src/lib/recurrence.js";
import { applyTimelineChange, changedFields } from "../src/lib/timelineInteraction.js";
import { mergeChanges } from "../src/lib/mergeChanges.js";

/** Weekly repeats on chosen days. 2027-01-04 is a Monday. */
const WORKDAYS: Weekday[] = ["MO", "TU", "WE", "TH", "FR"];
const weekly = (byDay?: Weekday[], more: Partial<RecurrenceRule> = {}): RecurrenceRule => ({
  freq: "WEEKLY",
  interval: 1,
  ...(byDay ? { byDay } : {}),
  tzid: "UTC",
  ...more,
});
const jan = (day: number, time = "09:00") => `2027-01-${String(day).padStart(2, "0")}T${time}:00.000Z`;
/** Days of January the series falls on, without the skipped ones. */
const days = (event: SeriesFields) =>
  expandOccurrences(event, new Date(jan(1, "00:00")), new Date(jan(31, "23:59"))).map((o) => o.start.getUTCDate());
/** Moves the series by whole days on the timeline. */
const drag = <T extends SeriesFields>(event: T, by: number): T => {
  const to = (iso?: string) => iso && new Date(new Date(iso).getTime() + by * 86_400_000).toISOString();
  return applyTimelineChange(event, { startTime: to(event.startTime)!, endTime: to(event.endTime) }, null);
};

describe("the days of a weekly repeat", () => {
  it("are its start's, in the rule's zone, when none are chosen", () => {
    const evening = new Date("2027-01-05T01:00:00.000Z"); // Monday in New York.
    expect(weekdaysOf(weekly(undefined, { tzid: "America/New_York" }), evening)).toEqual(["MO"]);
    expect(weekdaysOf(weekly(), evening)).toEqual(["TU"]);
  });

  it("copes with an empty list and duplicates", () => {
    expect(days({ startTime: jan(4), recurrence: weekly([]) })).toEqual([4, 11, 18, 25]);
    expect(weekdaysOf(weekly([]), new Date(jan(4)))).toEqual(["MO"]);
    expect(days({ startTime: jan(4), recurrence: weekly(["WE", "MO", "WE"]) })).toEqual([4, 6, 11, 13, 18, 20, 25, 27]);
    expect(weekdaysOf(weekly(["WE", "MO", "WE"]), null)).toEqual(["MO", "WE"]);
  });

  it("are dropped with the unit, also a rule's from another client", () => {
    for (const freq of ["DAILY", "HOURLY", "MONTHLY"] as const) {
      expect(withUnit(weekly(["MO"]), freq, new Date(jan(4))).byDay, freq).toBeUndefined();
    }
    expect(withUnit({ freq: "DAILY", interval: 1, byDay: ["MO"], tzid: "UTC" }, "WEEKLY", new Date(jan(4)))).toEqual(weekly());
  });
});

describe("starting on a chosen day", () => {
  const starting = (day: number, rule: RecurrenceRule, keepWeeks?: boolean) =>
    startingOnChosenDay({ startTime: jan(day), endTime: jan(day, "10:30") }, rule, keepWeeks);

  it("moves to the next one, with the end", () => {
    expect(starting(2, weekly(WORKDAYS))).toEqual({ startTime: jan(4), endTime: jan(4, "10:30") });
    expect(starting(4, weekly(["SU"]))).toEqual({ startTime: jan(10), endTime: jan(10, "10:30") });
  });

  it("leaves a start on one, and other repeats, alone", () => {
    const times = { startTime: jan(2) };
    expect(startingOnChosenDay(times, weekly(["SA"]))).toBe(times);
    expect(startingOnChosenDay(times, weekly())).toBe(times);
    expect(startingOnChosenDay(times, undefined)).toBe(times);
    expect(startingOnChosenDay(times, { freq: "DAILY", interval: 1, byDay: ["MO"] })).toBe(times);
  });

  it("every few weeks, keeps the weeks when asked to", () => {
    // Friday the 8th, on Wednesdays from now on.
    expect(starting(8, weekly(["WE"], { interval: 2 })).startTime).toBe(jan(13));
    expect(starting(8, weekly(["WE"], { interval: 2 }), true).startTime).toBe(jan(20));
    // Wednesday the 6th, on Fridays: the same week.
    expect(starting(6, weekly(["FR"], { interval: 2 }), true).startTime).toBe(jan(8));
  });

  it("stays where it is when the weeks to keep are out of reach", () => {
    for (const interval of [500_000, 1_000_000_000, Number.MAX_SAFE_INTEGER]) {
      for (const tzid of ["UTC", "America/New_York", undefined]) {
        const times = { startTime: jan(8), endTime: jan(8, "10:30") };
        expect(startingOnChosenDay(times, weekly(["WE"], { interval, tzid }), true)).toBe(times);
      }
    }
  });

  it("keeps the local time and the duration when the clocks change in between", () => {
    const rule = weekly(["MO"], { tzid: "America/New_York" });
    // From Friday 2027-03-12 09:00 to Monday the 15th, 09:00. That is still to
    // come: should the rules there change, take a past year.
    expect(
      startingOnChosenDay({ startTime: "2027-03-12T14:00:00.000Z", endTime: "2027-03-12T15:00:00.000Z" }, rule)
    ).toEqual({ startTime: "2027-03-15T13:00:00.000Z", endTime: "2027-03-15T14:00:00.000Z" });
  });
});

describe("moving a series on the timeline", () => {
  it("one day follows the start, written out or not", () => {
    for (const rule of [weekly(), weekly(["FR"])]) {
      const moved = drag({ startTime: jan(1), recurrence: rule, skippedOccurrences: [jan(15)] }, 1);
      expect(days(moved)).toEqual([2, 9, 23, 30]);
      expect(describeRecurrence(moved.recurrence!, new Date(moved.startTime))).toBe("Repeats every Saturday");
    }
  });

  it("several days all move as far, and so do skips and moves", () => {
    const event = {
      startTime: jan(5),
      recurrence: weekly(["TU", "TH"]),
      skippedOccurrences: [jan(7)],
      occurrenceOverrides: [{ occurrence: jan(12), startTime: jan(12, "15:00") }],
    };
    const moved = drag(event, 1);
    expect(moved.recurrence).toEqual(weekly(["WE", "FR"]));
    expect(days(moved)).toEqual([6, 13, 15, 20, 22, 27, 29]);
    expect(moved.skippedOccurrences).toEqual([jan(8)]);
    expect(moved.occurrenceOverrides).toEqual([{ occurrence: jan(13), startTime: jan(13, "15:00") }]);
    // Back again, nothing has changed.
    expect(drag(moved, -1)).toEqual(event);
    // By a chosen day's distance they move just the same, and by a week the days stay.
    expect(days(drag(event, 2))[0]).toBe(7);
    expect(drag(event, 2).recurrence!.byDay).toEqual(["TH", "SA"]);
    expect(drag(event, 7).recurrence).toBe(event.recurrence);
    expect(drag(event, 7).skippedOccurrences).toEqual([jan(14)]);
  });

  it("a change of the time of day leaves the days, unless it passes midnight", () => {
    const event = { startTime: jan(4, "23:30"), recurrence: weekly(WORKDAYS) };
    const at = (startTime: string) => applyTimelineChange(event, { startTime }, null).recurrence!;
    expect(at(jan(4, "22:30"))).toBe(event.recurrence);
    expect(at(jan(5, "00:30")).byDay).toEqual(["TU", "WE", "TH", "FR", "SA"]);
  });

  it("every two weeks, the start stays an occurrence and skips stay with theirs", () => {
    // Wednesday the 6th and Friday the 8th, two weeks later the 20th and 22nd.
    const event = { startTime: jan(6), recurrence: weekly(["WE", "FR"], { interval: 2 }), skippedOccurrences: [jan(8)] };
    expect(days(drag(event, 1))).toEqual([7, 21, 23]);
    // To Saturday and Monday. Friday the 8th crosses into a week without
    // the series, so its counterpart is the next Monday that has it.
    const across = drag(event, 3);
    expect(across.recurrence!.byDay).toEqual(["MO", "SA"]);
    expect(across.skippedOccurrences).toEqual([jan(18)]);
    expect(days(across)).toEqual([9, 23]);
    expect(days({ ...across, skippedOccurrences: [] })).toEqual([9, 18, 23]);
  });

  it("a skip whose week is out of reach stays, or goes if it would skip another day", () => {
    const event = { startTime: jan(5), recurrence: weekly(["TU", "SU"], { interval: 1_000_000_000 }), skippedOccurrences: [jan(10)] };
    expect(drag(event, 1).skippedOccurrences).toEqual([jan(10)]);
    const three = { ...event, recurrence: weekly(["TU", "SA", "SU"], { interval: 1_000_000_000 }) };
    expect(drag(three, 1).skippedOccurrences).toEqual([]);
  });

  it("each skip stays with its occurrence, whatever the days, interval and distance", { timeout: 30_000 }, () => {
    const all: Weekday[] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
    const occurrences = (event: SeriesFields) =>
      expandOccurrences(event, new Date(jan(1, "00:00")), new Date("2027-07-01T00:00:00.000Z"), { includeSkipped: true });
    for (let mask = 1; mask < 128; mask += 3) {
      const byDay = all.filter((_, i) => mask & (1 << i));
      for (const interval of [1, 2, 3]) {
        const rule = weekly(byDay, { interval });
        const { startTime } = startingOnChosenDay({ startTime: jan(11) }, rule);
        // The nth occurrence is skipped, for a few n.
        const nth = [0, 1, 2, 5];
        const before = { startTime, recurrence: rule };
        const skippedOccurrences = nth.map((n) => occurrences(before)[n]!.start.toISOString());
        for (const by of [-8, -1, 3, 9]) {
          const after = occurrences(drag({ ...before, skippedOccurrences }, by));
          const skipped = after.flatMap((o, n) => (o.skipped ? [n] : []));
          expect(skipped, `${byDay.join()} every ${interval}, by ${by}`).toEqual(nth);
        }
      }
    }
  });

  it("daily repeats limited to some days by another client move along too", () => {
    const event = { startTime: jan(4), recurrence: { freq: "DAILY" as const, interval: 1, byDay: ["MO" as const, "TU" as const], tzid: "UTC" } };
    expect(days(drag(event, 1))).toEqual([5, 6, 12, 13, 19, 20, 26, 27]);
  });

  it("in the edit panel, only a single day follows the start", () => {
    const [from, to] = [new Date(jan(4)), new Date(jan(5))];
    expect(followStart(weekly(["MO"]), from, to)).toEqual(weekly(["TU"]));
    const both = weekly(["MO", "WE"]);
    expect(followStart(both, from, to)).toBe(both);
    expect(movedWithStart(both, from, to)).toEqual(weekly(["TU", "TH"]));
    // Not on that day to begin with: chosen elsewhere, so kept.
    const wednesday = weekly(["WE"]);
    expect(followStart(wednesday, from, to)).toBe(wednesday);
  });

  it("keeps what another device changed about the repeat meanwhile", () => {
    const base: EventContent = { title: "Gym", startTime: jan(4), recurrence: weekly(["MO", "WE"]) };
    const changes = changedFields(base, drag(base, 1));
    const latest = { ...base, recurrence: weekly(["MO", "FR"], { until: jan(30) }) };
    expect(mergeChanges(base, changes, latest).recurrence).toEqual(weekly(["TU", "SA"], { until: jan(30) }));
    // Moved there as well: once is enough.
    const moved = { ...drag(base, 1), title: "Gym", skippedOccurrences: [jan(6)] };
    expect(mergeChanges(base, changes, moved).recurrence).toEqual(weekly(["TU", "TH"]));
  });

  it("moved past its end, keeps one occurrence, also when another device changed the days meanwhile", () => {
    const base: EventContent = { title: "Gym", startTime: jan(4), recurrence: weekly(["MO", "WE"], { until: jan(7) }) };
    const moved = drag(base, 8);
    expect(moved.recurrence!.byDay).toEqual(["TU", "TH"]);
    expect(days(moved)).toEqual([12]);
    const latest = { ...base, recurrence: weekly(["MO", "FR"], { until: jan(9) }) };
    const merged = { ...latest, ...mergeChanges(base, changedFields(base, moved), latest) };
    expect(merged.recurrence!.byDay).toEqual(["TU", "SA"]);
    expect(days(merged)).toEqual([12]);
  });

  it("starts on a chosen day when another device changed the days meanwhile", () => {
    for (const interval of [1, 2]) {
      const base: EventContent = {
        title: "Gym",
        startTime: jan(4),
        endTime: jan(4, "10:00"),
        recurrence: weekly(["MO", "WE"], { interval }),
      };
      const changes = { startTime: jan(6), endTime: jan(6, "10:00") };
      const later = { ...base, recurrence: weekly(["TU", "TH"], { interval }) };
      expect(mergeChanges(base, changes, later)).toMatchObject({ startTime: jan(7), endTime: jan(7, "10:00") });
      // The week goes on without a chosen day: the next one the series has.
      const earlier = { ...base, recurrence: weekly(["MO", "TU"], { interval }) };
      const merged = mergeChanges(base, changes, earlier);
      expect(merged.startTime).toBe(jan(interval === 1 ? 11 : 18));
      expect(days({ ...earlier, ...merged })).toEqual(days({ ...earlier, ...changes }));
    }
  });
});

describe("describing chosen days", () => {
  it.each<[RecurrenceRule, string]>([
    [weekly(WORKDAYS), "Repeats every weekday"],
    [weekly(["FR"]), "Repeats every Friday"],
    [weekly(["TH", "TU", "TH"]), "Repeats every Tuesday and Thursday"],
    [weekly(["TU", "TH"], { interval: 2 }), "Repeats every 2 weeks on Tuesday and Thursday"],
    [weekly(WORKDAYS, { interval: 3 }), "Repeats every 3 weeks on weekdays"],
    [weekly([...WORKDAYS, "SA", "SU"]), "Repeats every day"],
    [weekly([]), "Repeats every week"],
    [{ freq: "DAILY", interval: 1, byDay: ["MO"] }, "Repeats every Monday"],
    [{ freq: "HOURLY", interval: 2, byDay: WORKDAYS }, "Repeats every 2 hours, only on weekdays"],
  ])("%j", (rule, text) => {
    expect(describeRecurrence(rule)).toBe(text);
  });

  it("includes the end, and the start's day when none is chosen", () => {
    const until = new Date(2027, 0, 30, 12);
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(until);
    expect(describeRecurrence(weekly(WORKDAYS, { until: until.toISOString() }))).toBe(`Repeats every weekday until ${date}`);
    expect(describeRecurrence(weekly(), new Date(jan(1)))).toBe("Repeats every Friday");
  });
});
