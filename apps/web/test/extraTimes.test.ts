import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventContentSchema, type EventContent, type RecurrenceRule } from "@schedule-app/shared";
import {
  activeOverrides,
  exceptionsFollowingStart,
  expandOccurrences,
  firstOccurrence,
  readableRule,
  validateRepeat,
  withExtraTimes,
  withUnit,
  type SeriesFields,
} from "../src/lib/recurrence.js";
import { hasExtraTimes, movingOccurrence, movingStart, timesPerDay } from "../src/lib/seriesTimes.js";
import { applyTimelineChange, changedFields } from "../src/lib/timelineInteraction.js";
import { ChangedElsewhereError, mergeChanges } from "../src/lib/mergeChanges.js";

/** On a device in New York: clocks forward on 2027-03-14, back on
 * 2027-11-07. */
const NEW_YORK = "America/New_York";
const deviceZone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = NEW_YORK;
});
afterAll(() => {
  if (deviceZone === undefined) delete process.env.TZ;
  else process.env.TZ = deviceZone;
});

const ny = (local: string) => new Date(Temporal.PlainDateTime.from(local).toZonedDateTime(NEW_YORK).epochMilliseconds).toISOString();
const local = (date: Date | string) =>
  Temporal.Instant.fromEpochMilliseconds(new Date(date).getTime()).toZonedDateTimeISO(NEW_YORK).toPlainDateTime().toString({ smallestUnit: "minute" });
const shown = (event: SeriesFields, from: string, to: string) =>
  expandOccurrences(event, new Date(ny(from)), new Date(ny(to))).map((o) => local(o.start));

const daily = (extraTimes: string[], more: Partial<RecurrenceRule> = {}): RecurrenceRule => ({
  freq: "DAILY",
  interval: 1,
  tzid: NEW_YORK,
  extraTimes,
  ...more,
});
/** Brush teeth, every day at 07:30 and 21:15, from Monday 7 June. */
const teeth: EventContent = {
  title: "Brush teeth",
  startTime: ny("2027-06-07T07:30"),
  endTime: ny("2027-06-07T07:35"),
  recurrence: daily(["21:15"]),
};
/** The series after dragging the occurrence at `from` to `to`. */
const dragged = <T extends SeriesFields>(event: T, from: string, to: string): T => {
  const lasts = event.endTime ? Date.parse(event.endTime) - Date.parse(event.startTime) : null;
  const endTime = lasts === null ? undefined : new Date(Date.parse(ny(to)) + lasts).toISOString();
  const next = applyTimelineChange(event, { startTime: ny(to), endTime, grabbed: ny(from) }, null);
  if ("title" in next) expect(EventContentSchema.safeParse(next).error).toBeUndefined();
  return next;
};
const FIRST_DAYS = ["2027-06-06T00:00", "2027-06-09T23:59"] as const;

describe("expanding several times a day", () => {
  it("repeats at each time, for as long, and not before the start on the first day", () => {
    expect(shown(teeth, ...FIRST_DAYS)).toEqual([
      "2027-06-07T07:30", "2027-06-07T21:15", "2027-06-08T07:30", "2027-06-08T21:15", "2027-06-09T07:30", "2027-06-09T21:15",
    ]);
    const evening = expandOccurrences(teeth, new Date(ny("2027-06-08T12:00")), new Date(ny("2027-06-09T00:00")));
    expect(evening.map((o) => local(o.end!))).toEqual(["2027-06-08T21:20"]);
    const early = { ...teeth, recurrence: daily(["06:00"]) };
    expect(shown(early, "2027-06-06T00:00", "2027-06-08T12:00")).toEqual(["2027-06-07T07:30", "2027-06-08T06:00", "2027-06-08T07:30"]);
    expect(local(firstOccurrence(early)!)).toBe("2027-06-07T07:30");
  });

  it("keeps each local time across a change of clocks, and shows two that meet once", () => {
    const night = { startTime: ny("2027-03-12T02:30"), recurrence: daily(["03:30"]) };
    expect(shown(night, "2027-03-13T00:00", "2027-03-15T23:00")).toEqual([
      "2027-03-13T02:30", "2027-03-13T03:30", "2027-03-14T03:30", "2027-03-15T02:30", "2027-03-15T03:30",
    ]);
  });

  it("counts days, whatever the number of times", () => {
    const twice = { ...teeth, recurrence: daily(["06:00", "21:15"], { count: 2 }) };
    expect(shown(twice, "2027-06-01T00:00", "2027-07-01T00:00")).toEqual([
      "2027-06-07T07:30", "2027-06-07T21:15", "2027-06-08T06:00", "2027-06-08T07:30", "2027-06-08T21:15",
    ]);
  });

  it("works weekly, monthly and yearly, and not by the hour", () => {
    const weekly = { ...teeth, recurrence: daily(["21:15"], { freq: "WEEKLY", byDay: ["MO", "TH"] }) };
    expect(shown(weekly, "2027-06-07T00:00", "2027-06-11T00:00")).toEqual([
      "2027-06-07T07:30", "2027-06-07T21:15", "2027-06-10T07:30", "2027-06-10T21:15",
    ]);
    const monthly = { ...teeth, recurrence: daily(["21:15"], { freq: "MONTHLY", byDay: ["MO"], bySetPos: [1] }) };
    expect(shown(monthly, "2027-07-01T00:00", "2027-07-31T00:00")).toEqual(["2027-07-05T07:30", "2027-07-05T21:15"]);
    const yearly = { ...teeth, recurrence: daily(["21:15"], { freq: "YEARLY" }) };
    expect(shown(yearly, "2028-01-01T00:00", "2028-12-31T00:00")).toEqual(["2028-06-07T07:30", "2028-06-07T21:15"]);
    const hourly = { ...teeth, recurrence: daily(["21:15"], { freq: "HOURLY", interval: 12 }) };
    expect(timesPerDay(hourly)).toBe(1);
  });

  it("limits the item, not each time, and leaves none out before the limit", () => {
    const often = { ...teeth, recurrence: daily(["01:00", "03:00", "05:00", "09:00", "11:00", "13:00", "15:00", "17:00", "19:00", "21:00", "23:00"]) };
    const all = shown(often, "2027-06-08T00:00", "2030-01-01T00:00");
    expect(all).toHaveLength(500);
    expect(all).toEqual(shown(often, "2027-06-08T00:00", `${all[499]!.slice(0, 10)}T23:59`).slice(0, 500));
    expect(all).toEqual([...all].sort());
  });

  it("skips and moves one time only", () => {
    const event: SeriesFields = {
      ...teeth,
      skippedOccurrences: [ny("2027-06-08T07:30")],
      occurrenceOverrides: [{ occurrence: ny("2027-06-08T21:15"), startTime: ny("2027-06-08T23:00") }],
    };
    expect(shown(event, "2027-06-08T00:00", "2027-06-09T12:00")).toEqual(["2027-06-08T23:00", "2027-06-09T07:30"]);
    expect(activeOverrides(event)).toHaveLength(1);
    expect(activeOverrides({ ...event, occurrenceOverrides: [{ occurrence: ny("2027-06-08T21:16"), startTime: ny("2027-06-08T23:00") }] })).toEqual([]);
  });

  it("finds a series empty only when every time is skipped", () => {
    const once = daily(["21:15"], { count: 1 });
    expect(validateRepeat(teeth.startTime, once, [teeth.startTime])).toBeNull();
    expect(validateRepeat(teeth.startTime, once, [teeth.startTime, ny("2027-06-07T21:15")])).toMatch(/Every occurrence is skipped/);
  });
});

describe("extra times that can't be used", () => {
  const read = (rule: unknown) => readableRule(rule, new Date(teeth.startTime))?.extraTimes;
  it("are dropped, and the rest still work", () => {
    expect(read({ ...daily([]), extraTimes: ["21:15", "25:00", 7, "21:15:00", null, "12:00"] })).toEqual(["21:15", "12:00"]);
    expect(read({ ...daily([]), extraTimes: "21:15" })).toBeUndefined();
    expect(read({ ...daily([]), extraTimes: Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`) })).toHaveLength(11);
    const usable = daily(["21:15"]);
    expect(readableRule(usable, new Date(teeth.startTime))).toBe(usable);
  });
  it("include all of them without a usable time zone, or by the hour", () => {
    expect(read({ ...daily(["21:15"]), tzid: "Nowhere/Nope" })).toBeUndefined();
    expect(read({ ...daily(["21:15"]), freq: "HOURLY" })).toBeUndefined();
  });
  it("include the start's own", () => {
    expect(hasExtraTimes({ ...teeth, recurrence: daily(["07:30"]) })).toBe(false);
  });
});

describe("adding the first extra time to an older series", () => {
  const both = (event: SeriesFields, recurrence: RecurrenceRule) => ({
    ...event,
    recurrence,
    ...exceptionsFollowingStart(event, event.startTime, recurrence),
  });
  it("gives it a time zone and keeps its skips and moves", () => {
    const old: SeriesFields = {
      startTime: ny("2027-01-04T07:00"),
      recurrence: { freq: "DAILY", interval: 1 },
      skippedOccurrences: [ny("2027-07-05T08:00")],
    };
    const rule = withExtraTimes(old.recurrence!, new Date(old.startTime), ["21:15"])!;
    expect(rule).toEqual(daily(["21:15"]));
    expect(shown(both(old, rule), "2027-07-05T00:00", "2027-07-06T12:00")).toEqual(["2027-07-05T21:15", "2027-07-06T07:00"]);
  });
  it("does so for a monthly one, on the local date", () => {
    // 20:00 on the 6th is the 7th in UTC.
    const old: SeriesFields = {
      startTime: ny("2027-01-06T20:00"),
      recurrence: { freq: "MONTHLY", interval: 1 },
      skippedOccurrences: [ny("2027-07-06T21:00")],
      occurrenceOverrides: [{ occurrence: ny("2027-08-06T21:00"), startTime: ny("2027-08-09T10:00") }],
    };
    const next = both(old, withExtraTimes(old.recurrence!, new Date(old.startTime), ["07:00"])!);
    expect(shown(next, "2027-07-01T00:00", "2027-09-30T00:00")).toEqual([
      "2027-07-06T07:00", "2027-08-06T07:00", "2027-08-09T10:00", "2027-09-06T07:00", "2027-09-06T20:00",
    ]);
  });
  it("isn't possible by the hour, and they go with the unit", () => {
    expect(withExtraTimes({ freq: "HOURLY", interval: 1 }, new Date(teeth.startTime), ["21:15"])).toBeNull();
    expect(withUnit(daily(["21:15"]), "HOURLY", new Date(teeth.startTime))).toEqual({ freq: "HOURLY", interval: 1 });
    expect(withUnit(daily(["21:15"]), "MONTHLY", new Date(teeth.startTime)).extraTimes).toEqual(["21:15"]);
    expect(withUnit(daily(["21:15"], { freq: "YEARLY" }), "MINUTELY", null).extraTimes).toBeUndefined();
  });
});

/** Says that the time now at `at` was first at `name`, so that what was
 * checked off stays with it (occurrenceKeys.ts). */
const history = (at: string, name: string) => [{ id: 0, unit: "day", from: Date.UTC(2027, 5, 7) / 86_400_000, times: [{ at, name }] }];

describe("moving one of several times", () => {
  it("changes only that time", () => {
    const next = dragged(teeth, "2027-06-10T21:15", "2027-06-10T21:45");
    expect(next).toEqual({ ...teeth, recurrence: daily(["21:45"]), history: history("21:45", "21:15") });
    expect(changedFields(teeth, next)).toEqual({ recurrence: daily(["21:45"]), history: history("21:45", "21:15") });
    expect(dragged(teeth, "2027-06-10T07:30", "2027-06-10T08:00")).toMatchObject({ startTime: ny("2027-06-07T08:00"), recurrence: daily(["21:15"]) });
  });

  it("past the others keeps the same set, also on the first day", () => {
    const next = dragged(teeth, "2027-06-10T07:30", "2027-06-10T22:00");
    expect(next).toMatchObject({ startTime: ny("2027-06-07T21:15"), endTime: ny("2027-06-07T21:20"), recurrence: daily(["22:00"]) });
    expect(next.skippedOccurrences).toBeUndefined();
    expect(shown(next, ...FIRST_DAYS).slice(0, 3)).toEqual(["2027-06-07T21:15", "2027-06-07T22:00", "2027-06-08T21:15"]);

    const back = dragged(teeth, "2027-06-10T21:15", "2027-06-10T06:00");
    expect(shown(back, ...FIRST_DAYS).slice(0, 3)).toEqual(["2027-06-07T06:00", "2027-06-07T07:30", "2027-06-08T06:00"]);
  });

  it("adds no occurrence on the first day", () => {
    // 06:00 begins on the second day, and still does at 08:00.
    const early = { ...teeth, recurrence: daily(["06:00"]) };
    const next = dragged(early, "2027-06-10T06:00", "2027-06-10T08:00");
    expect(shown(next, ...FIRST_DAYS).slice(0, 3)).toEqual(["2027-06-07T07:30", "2027-06-08T07:30", "2027-06-08T08:00"]);
  });

  it("to another day moves all the times", () => {
    const next = dragged(teeth, "2027-06-10T21:15", "2027-06-12T21:45");
    expect(next).toMatchObject({ startTime: ny("2027-06-09T07:30"), recurrence: daily(["21:45"]) });
    const weekly = { ...teeth, recurrence: daily(["21:15"], { freq: "WEEKLY", byDay: ["MO", "WE"] }) };
    expect(dragged(weekly, "2027-06-09T21:15", "2027-06-10T21:15")).toMatchObject({
      startTime: ny("2027-06-08T07:30"),
      recurrence: { byDay: ["TU", "TH"], extraTimes: ["21:15"] },
    });
    const monthly = { ...teeth, startTime: ny("2027-07-05T07:30"), endTime: undefined, recurrence: daily(["21:15"], { freq: "MONTHLY", byDay: ["MO"], bySetPos: [1] }), skippedOccurrences: [ny("2027-08-02T21:15")] };
    const tuesdays = dragged(monthly, "2027-07-05T21:15", "2027-07-06T22:00");
    expect(shown(tuesdays, "2027-07-01T00:00", "2027-08-31T00:00")).toEqual(["2027-07-06T07:30", "2027-07-06T22:00", "2027-08-03T07:30"]);
  });

  it("changes how long every time lasts", () => {
    const longer = applyTimelineChange(teeth, { startTime: ny("2027-06-10T21:15"), endTime: ny("2027-06-10T21:25"), grabbed: ny("2027-06-10T21:15") }, null);
    expect(longer).toEqual({ ...teeth, endTime: ny("2027-06-07T07:40") });
    // By its start: the end stays where it was.
    const earlier = applyTimelineChange(teeth, { startTime: ny("2027-06-10T21:05"), endTime: ny("2027-06-10T21:20"), grabbed: ny("2027-06-10T21:15") }, null);
    expect(earlier).toEqual({ ...teeth, endTime: ny("2027-06-07T07:45"), recurrence: daily(["21:05"]), history: history("21:05", "21:15") });
  });

  it("leaves the start's time when only the end changes, on a day the clocks skip it", () => {
    const night = { ...teeth, startTime: ny("2027-03-10T02:30"), endTime: ny("2027-03-10T02:40") };
    // 02:30 is 03:30 on the 14th.
    const grabbed = ny("2027-03-14T03:30");
    const longer = applyTimelineChange(night, { startTime: grabbed, endTime: ny("2027-03-14T04:00"), grabbed }, null);
    expect(longer).toEqual({ ...night, endTime: ny("2027-03-10T03:00") });
  });

  it("does nothing for an occurrence the series doesn't have", () => {
    expect(applyTimelineChange(teeth, { startTime: ny("2027-06-10T21:45"), grabbed: ny("2027-06-10T12:00") }, null)).toBe(teeth);
  });
});

describe("moving a time of an every-day repeat past midnight", () => {
  const all = (event: SeriesFields) => shown(event, "2027-06-01T00:00", "2027-06-12T00:00");

  it("leaves the other times, their first day and their skips", () => {
    const next = dragged({ ...teeth, skippedOccurrences: [ny("2027-06-09T07:30")] }, "2027-06-10T21:15", "2027-06-11T00:30");
    expect(next).toMatchObject({ startTime: teeth.startTime, recurrence: daily(["00:30"]), skippedOccurrences: [ny("2027-06-09T07:30")] });
    expect(all(next)).toEqual([
      "2027-06-07T07:30", "2027-06-08T00:30", "2027-06-08T07:30", "2027-06-09T00:30", "2027-06-10T00:30", "2027-06-10T07:30", "2027-06-11T00:30", "2027-06-11T07:30",
    ]);
  });

  it("takes the moved time's own skips and moves to its new day", () => {
    const event = {
      ...teeth,
      skippedOccurrences: [ny("2027-06-08T21:15")],
      occurrenceOverrides: [{ occurrence: ny("2027-06-09T21:15"), startTime: ny("2027-06-09T19:00"), endTime: ny("2027-06-09T19:05") }],
    };
    const next = dragged(event, "2027-06-10T21:15", "2027-06-11T00:30");
    expect(next.skippedOccurrences).toEqual([ny("2027-06-09T00:30")]);
    // It stays at the time it was moved to.
    expect(next.occurrenceOverrides).toEqual([{ ...event.occurrenceOverrides[0], occurrence: ny("2027-06-10T00:30") }]);
    expect(dragged(next, "2027-06-11T00:30", "2027-06-10T21:15")).toEqual(event);
  });

  it("works back past midnight too", () => {
    const next = dragged(teeth, "2027-06-10T07:30", "2027-06-09T23:00");
    expect(all(next).slice(0, 4)).toEqual(["2027-06-06T23:00", "2027-06-07T21:15", "2027-06-07T23:00", "2027-06-08T21:15"]);
  });

  it("with three times, adds or drops none on the first days", () => {
    const three = { ...teeth, recurrence: daily(["12:00", "21:15"]) };
    expect(all(dragged(three, "2027-06-10T12:00", "2027-06-09T20:00")).slice(0, 4)).toEqual([
      "2027-06-06T20:00", "2027-06-07T07:30", "2027-06-07T20:00", "2027-06-07T21:15",
    ]);
    expect(all(dragged(three, "2027-06-10T12:00", "2027-06-11T08:00")).slice(0, 4)).toEqual([
      "2027-06-07T07:30", "2027-06-07T21:15", "2027-06-08T07:30", "2027-06-08T08:00",
    ]);
  });

  it("moves all the times by 24 hours or more, or when it isn't every day", () => {
    expect(all(dragged(teeth, "2027-06-10T21:15", "2027-06-11T21:15")).slice(0, 2)).toEqual(["2027-06-08T07:30", "2027-06-08T21:15"]);
    const everyOther = { ...teeth, recurrence: daily(["21:15"], { interval: 2 }) };
    expect(all(dragged(everyOther, "2027-06-09T21:15", "2027-06-10T00:30"))).toEqual([
      "2027-06-08T00:30", "2027-06-08T07:30", "2027-06-10T00:30", "2027-06-10T07:30",
    ]);
  });
});

describe("a time moved onto another", () => {
  it("keeps one, also within the same minute", () => {
    const next = dragged(teeth, "2027-06-10T07:30", "2027-06-10T21:15:20");
    expect(next).toMatchObject({ startTime: ny("2027-06-07T21:15"), recurrence: { freq: "DAILY", interval: 1, tzid: NEW_YORK } });
    expect(timesPerDay(next)).toBe(1);
  });

  it("is skipped only where both were; of the moves, the one already there stays", () => {
    const event = {
      ...teeth,
      skippedOccurrences: [ny("2027-06-08T07:30"), ny("2027-06-08T21:15"), ny("2027-06-09T07:30"), ny("2027-06-10T21:15")],
      occurrenceOverrides: [
        { occurrence: ny("2027-06-10T07:30"), startTime: ny("2027-06-10T10:00") },
        { occurrence: ny("2027-06-11T07:30"), startTime: ny("2027-06-11T10:00") },
        { occurrence: ny("2027-06-11T21:15"), startTime: ny("2027-06-11T23:00") },
      ],
    };
    const next = dragged(event, "2027-06-12T21:15", "2027-06-12T07:30");
    expect(shown(next, "2027-06-07T00:00", "2027-06-12T12:00")).toEqual([
      "2027-06-07T07:30", "2027-06-09T07:30", "2027-06-10T10:00", "2027-06-11T10:00", "2027-06-12T07:30",
    ]);
    expect(next.occurrenceOverrides).toHaveLength(2);
  });
});

/** Everything that is on the schedule, before and after many random moves,
 * against the plain rule: each time's occurrences move together, and
 * nothing else appears or disappears. */
describe("random moves", () => {
  let seed = 98;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const DAY = 86_400_000;
  const wall = (iso: Date | string) => Date.parse(`${local(iso)}Z`);
  const text = (ms: number) => new Date(ms).toISOString().slice(0, 16);

  it("keep every occurrence, and add none", { timeout: 30_000 }, () => {
    for (let i = 0; i < 300; i++) {
      const quarters = new Set<number>();
      while (quarters.size < int(2, 5)) quarters.add(int(0, 95));
      const [own, ...extra] = [...quarters].map((q) => q * 900_000);
      const clock = (ms: number) => text(ms).slice(11);
      const kind = int(0, 3);
      const more: Partial<RecurrenceRule> =
        kind < 2 ? {} : kind === 2 ? { interval: 2 } : { freq: "WEEKLY", byDay: ["MO", "TH"] };
      const start = Date.UTC(2027, 5, 7) + own!;
      const ends = random();
      if (ends < 0.4) more.count = int(1, 6);
      else if (ends < 0.7) more.until = ny(`${text(start + int(0, 12) * DAY).slice(0, 10)}T23:59:59`);
      const event: SeriesFields = { startTime: ny(text(start)), recurrence: daily(extra.map(clock), more) };
      const window = [new Date(ny("2027-05-20T00:00")), new Date(ny("2027-07-10T00:00"))] as const;
      const every = expandOccurrences(event, ...window).map((o) => o.start.toISOString());
      event.skippedOccurrences = every.filter((_, n) => n < 12 && random() < 0.25);

      const grabbed = every[int(0, Math.min(every.length - 1, 8))]!;
      const from = wall(grabbed);
      const to = from + int(-130, 130) * 900_000;
      const days = Math.floor(to / DAY) - Math.floor(from / DAY);
      const alone = kind < 2 && Math.abs(to - from) < DAY;
      // An end date stays where it is, so a move can carry the last one past
      // it, or bring in the one that came after it.
      const endless = { ...event, recurrence: { ...event.recurrence!, until: undefined } };
      const visible = expandOccurrences(endless, ...window).map((o) => wall(o.start));
      const expected = new Set(
        visible.map((at) => (at % DAY === from % DAY ? at + (to - from) : alone ? at : at + days * DAY)).map(text)
      );
      const moved = movingOccurrence(event, new Date(grabbed), { startTime: ny(text(to)) })!;
      const until = moved.fields.recurrence!.until;
      if (until) for (const one of expected) if (Date.parse(ny(one)) > Date.parse(until)) expected.delete(one);
      const actual = new Set(shown({ ...event, ...moved.fields }, "2027-05-20T00:00", "2027-07-10T00:00"));
      // What moves across the window's edges is only in one of them.
      const inside = (at: string) => at > "2027-05-25" && at < "2027-07-05";
      expect([...actual].filter(inside).sort(), JSON.stringify({ i, event, grabbed: text(from), to: text(to), moved })).toEqual(
        [...expected].filter(inside).sort()
      );
    }
  });
});

describe("typing a new start", () => {
  const typed = (event: EventContent, to: string) => movingStart(event, { startTime: ny(to), endTime: ny(`${to.slice(0, 14)}59`) }, event.recurrence!)!;
  it("with another time moves only the start's time", () => {
    expect(typed(teeth, "2027-06-07T08:00")).toMatchObject({ startTime: ny("2027-06-07T08:00"), recurrence: daily(["21:15"]) });
    expect(typed(teeth, "2027-06-07T22:00")).toMatchObject({ startTime: ny("2027-06-07T21:15"), recurrence: daily(["22:00"]) });
  });
  it("with another date always moves all the times", () => {
    const next = { ...teeth, ...typed(teeth, "2027-06-08T00:30") };
    expect(shown(next, ...FIRST_DAYS)).toEqual(["2027-06-08T00:30", "2027-06-08T21:15", "2027-06-09T00:30", "2027-06-09T21:15"]);
  });
});

describe("changes on two devices", () => {
  const skipped = { ...teeth, skippedOccurrences: [ny("2027-06-08T21:15")] };
  it("aren't merged when one of them moved a time", () => {
    const mine = changedFields(teeth, dragged(teeth, "2027-06-10T21:15", "2027-06-10T22:00")) as Partial<EventContent>;
    expect(mergeChanges(teeth, mine, teeth)).toEqual(mine);
    expect(() => mergeChanges(teeth, mine, skipped)).toThrow(ChangedElsewhereError);
    const theirs = dragged(teeth, "2027-06-10T21:15", "2027-06-10T22:00");
    const until = { recurrence: { ...teeth.recurrence!, until: ny("2027-07-01T23:59") } };
    expect(() => mergeChanges(teeth, until, theirs)).toThrow(ChangedElsewhereError);
  });
  it("are refused with the message for the whole series when both moved the start", () => {
    const mine = changedFields(teeth, dragged(teeth, "2027-06-10T07:30", "2027-06-10T08:00")) as Partial<EventContent>;
    const theirs = dragged(teeth, "2027-06-10T07:30", "2027-06-10T09:00");
    expect(() => mergeChanges(teeth, mine, theirs)).toThrow(/^This event was changed on another device/);
  });
  it("are when the times stay", () => {
    const until = { recurrence: { ...teeth.recurrence!, until: ny("2027-07-01T23:59") } };
    expect({ ...skipped, ...mergeChanges(teeth, until, skipped) }).toEqual({ ...skipped, ...until });
    const skip = { skippedOccurrences: [ny("2027-06-09T07:30")] };
    expect(mergeChanges(teeth, skip, skipped).skippedOccurrences).toHaveLength(2);
  });
});
