import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventContentSchema, type EventContent, type RecurrenceRule } from "@schedule-app/shared";
import { describeRecurrence, expandOccurrences, withUnit, type SeriesFields } from "../src/lib/recurrence.js";
import {
  editedTimes,
  repeatedTimes,
  startMeetsTime,
  timeDrafts,
  withDrafts,
  withNewDraft,
  type TimeDraft,
} from "../src/lib/timeDrafts.js";

/** Editing the times of day of one item, on a device in New York. */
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
const local = (date: Date) =>
  Temporal.Instant.fromEpochMilliseconds(date.getTime()).toZonedDateTimeISO(NEW_YORK).toPlainDateTime().toString({ smallestUnit: "minute" });
const shown = (event: SeriesFields, from: string, to: string) =>
  expandOccurrences(event, new Date(ny(from)), new Date(ny(to))).map((o) => local(o.start));
const daily = (extraTimes: string[], more: Partial<RecurrenceRule> = {}): RecurrenceRule => ({ freq: "DAILY", interval: 1, tzid: NEW_YORK, extraTimes, ...more });

const teeth: EventContent & { startTime: string } = {
  title: "Brush teeth",
  startTime: ny("2027-06-07T07:30"),
  endTime: ny("2027-06-07T07:35"),
  recurrence: daily(["12:00", "21:15"]),
  skippedOccurrences: [ny("2027-06-08T12:00"), ny("2027-06-08T21:15")],
  occurrenceOverrides: [{ occurrence: ny("2027-06-09T21:15"), startTime: ny("2027-06-09T19:00"), endTime: ny("2027-06-09T19:05") }],
};
const typed = (drafts: TimeDraft[], was: string, text: string) => drafts.map((one) => (one.was === was ? { ...one, text } : one));
const without = (drafts: TimeDraft[], was: string) => drafts.filter((one) => one.was !== was);
const adding = (drafts: TimeDraft[], text: string) => {
  const next = withNewDraft(drafts)!;
  return [...next.slice(0, -1), { ...next.at(-1)!, text }];
};
const save = <T extends SeriesFields>(event: T, drafts: TimeDraft[], start?: string, recurrence = event.recurrence!) => {
  const startTime = start ? ny(start) : event.startTime;
  const lasts = event.endTime ? Date.parse(event.endTime) - Date.parse(event.startTime) : null;
  const endTime = start && lasts !== null ? new Date(Date.parse(startTime) + lasts).toISOString() : event.endTime;
  const next = { ...event, ...editedTimes(event, { startTime, endTime }, recurrence, drafts, start !== undefined) };
  if ("title" in next) expect(EventContentSchema.safeParse(next).error).toBeUndefined();
  return next;
};

describe("editing the extra times of a series", () => {
  const drafts = timeDrafts(teeth);

  it("changes nothing when none was edited", () => {
    expect(editedTimes(teeth, teeth, teeth.recurrence!, drafts, false)).toBeNull();
    // A dragged time isn't rounded, and the field shows minutes.
    const exact = { ...teeth, recurrence: daily(["21:15:20.5"]) };
    expect(timeDrafts(exact)[0]!.text).toBe("21:15");
    expect(editedTimes(exact, exact, exact.recurrence, timeDrafts(exact), false)).toBeNull();
  });

  it("takes the skips and moves of a changed time along, and leaves the others'", () => {
    const next = save(teeth, typed(drafts, "21:15", "21:45"));
    expect(next.recurrence).toEqual(daily(["12:00", "21:45"]));
    expect(next.skippedOccurrences).toEqual([ny("2027-06-08T12:00"), ny("2027-06-08T21:45")]);
    expect(next.occurrenceOverrides).toEqual([{ ...teeth.occurrenceOverrides![0], occurrence: ny("2027-06-09T21:45") }]);
    expect(next.startTime).toBe(teeth.startTime);
  });

  it("does so when the end of the repeat is changed as well", () => {
    const until = ny("2027-07-01T23:59:59");
    const next = save(teeth, typed(drafts, "21:15", "21:45"), undefined, { ...teeth.recurrence!, until });
    expect(next.recurrence).toEqual(daily(["12:00", "21:45"], { until }));
    expect(next.skippedOccurrences).toContain(ny("2027-06-08T21:45"));
  });

  it("drops those of a removed time", () => {
    const next = save(teeth, without(drafts, "21:15"));
    expect(next).toMatchObject({ recurrence: daily(["12:00"]), skippedOccurrences: [ny("2027-06-08T12:00")], occurrenceOverrides: [] });
    const { extraTimes: _none, ...rule } = teeth.recurrence!;
    expect(save(teeth, []).recurrence).toEqual(rule);
  });

  it("tells a changed time from one removed and another added", () => {
    const next = save(teeth, adding(without(drafts, "21:15"), "21:45"));
    expect(next.recurrence).toEqual(daily(["12:00", "21:45"]));
    expect(next.skippedOccurrences).toEqual([ny("2027-06-08T12:00")]);
  });

  it("adds one, from the next day if it is before the start", () => {
    const next = save(teeth, adding(drafts, "06:00"));
    expect(next.startTime).toBe(teeth.startTime);
    expect(next.skippedOccurrences).toEqual(teeth.skippedOccurrences);
    expect(shown(next, "2027-06-07T00:00", "2027-06-08T08:00")).toEqual([
      "2027-06-07T07:30", "2027-06-07T12:00", "2027-06-07T21:15", "2027-06-08T06:00", "2027-06-08T07:30",
    ]);
  });

  it("can swap two times, or the start with one", () => {
    const swapped = save(teeth, typed(typed(drafts, "12:00", "21:15"), "21:15", "12:00"));
    expect(swapped.recurrence).toEqual(teeth.recurrence);
    expect(swapped.occurrenceOverrides![0]!.occurrence).toBe(ny("2027-06-09T12:00"));
    const start = save(teeth, typed(drafts, "21:15", "07:30"), "2027-06-07T21:15");
    expect(start).toMatchObject({ startTime: teeth.startTime, endTime: teeth.endTime, recurrence: daily(["12:00", "21:15"]) });
    expect(start.skippedOccurrences).toEqual([ny("2027-06-08T07:30"), ny("2027-06-08T12:00")]);
  });

  it("makes one of three that are typed onto the same time", () => {
    const next = save(teeth, typed(drafts, "12:00", "21:15"), "2027-06-07T21:15");
    expect(next.recurrence!.extraTimes).toBeUndefined();
    // Only skipped if all of them were.
    expect(shown(next, "2027-06-07T00:00", "2027-06-10T00:00")).toEqual(["2027-06-07T21:15", "2027-06-08T21:15", "2027-06-09T19:00"]);
  });

  it("moves all the times with another date", () => {
    const next = save(teeth, typed(drafts, "12:00", "13:00"), "2027-06-08T07:30");
    expect(shown(next, "2027-06-07T00:00", "2027-06-09T14:00")).toEqual([
      "2027-06-08T07:30", "2027-06-08T13:00", "2027-06-08T21:15", "2027-06-09T07:30",
    ]);
  });

  it("leaves a typed end of the repeat, for the panel to refuse", () => {
    const until = ny("2027-06-01T23:59:59");
    expect(save(teeth, typed(drafts, "12:00", "13:00"), undefined, { ...teeth.recurrence!, until }).recurrence!.until).toBe(until);
  });

  it("moving 12 times with thousands of skips stays quick", () => {
    const hours = Array.from({ length: 11 }, (_, i) => `${String(i + 10)}:00`);
    const event: SeriesFields = { startTime: teeth.startTime, recurrence: daily(hours) };
    const from = Date.parse(ny("2027-06-08T07:30"));
    event.skippedOccurrences = Array.from({ length: 300 }, (_, day) => [0, 150, 330].map((min) => new Date(from + day * 86_400_000 + min * 60_000).toISOString())).flat();
    const next = save(event, typed(timeDrafts(event), "10:00", "10:15"));
    expect(next.skippedOccurrences).toHaveLength(900);
    expect(next.skippedOccurrences).toContain(ny("2027-06-08T10:15"));
  });
});

describe("the first extra times", () => {
  const added = adding([], "21:15");

  it("go with a new item, each once and without the start's own", () => {
    const start = new Date(ny("2027-06-07T07:30:12"));
    const rule = withDrafts({ freq: "DAILY", interval: 1 }, start, ["21:15", "07:30", "", "12:00", "21:15"].map((text, key) => ({ key, text })));
    expect(rule).toEqual(daily(["12:00", "21:15"]));
  });

  it("give an older series its time zone, and keep its skips, also when its start moves", () => {
    const old: SeriesFields = { startTime: ny("2027-01-04T07:00"), recurrence: { freq: "DAILY", interval: 1 }, skippedOccurrences: [ny("2027-07-05T08:00")] };
    const same = save(old, added);
    expect(same).toMatchObject({ recurrence: daily(["21:15"]), skippedOccurrences: [ny("2027-07-05T07:00")] });
    const moved = save(old, added, "2027-01-04T09:00", { freq: "DAILY", interval: 1, tzid: NEW_YORK });
    expect(moved.skippedOccurrences).toEqual([ny("2027-07-05T09:00")]);
  });

  it("do so for a monthly one", () => {
    const old: SeriesFields = { startTime: ny("2027-01-06T20:00"), recurrence: { freq: "MONTHLY", interval: 1 }, skippedOccurrences: [ny("2027-07-06T21:00")] };
    expect(shown(save(old, added), "2027-07-01T00:00", "2027-08-30T00:00")).toEqual(["2027-07-06T21:15", "2027-08-06T20:00", "2027-08-06T21:15"]);
  });

  it("aren't there by the hour", () => {
    const hourly = withUnit(teeth.recurrence!, "HOURLY", new Date(teeth.startTime));
    expect(editedTimes(teeth, teeth, hourly, [], false)).toBeNull();
    expect(hourly.extraTimes).toBeUndefined();
  });
});

describe("a time that is there already", () => {
  const drafts = timeDrafts(teeth);
  it("is found where it was typed", () => {
    expect(repeatedTimes(drafts, "07:30")).toEqual([]);
    expect(repeatedTimes(adding(drafts, "07:30"), "07:30")).toEqual([{ key: 2, time: "07:30", isStart: true }]);
    expect(repeatedTimes(adding(adding(drafts, "09:00"), "09:00"), "07:30")).toEqual([{ key: 3, time: "09:00", isStart: false }]);
    expect(repeatedTimes(typed(drafts, "12:00", "21:15"), "07:30")).toEqual([{ key: 0, time: "21:15", isStart: false }]);
    expect(repeatedTimes(adding(drafts, ""), "07:30")).toEqual([]);
    expect(startMeetsTime(drafts, "12:00")).toBe(true);
    expect(startMeetsTime(typed(drafts, "12:00", "13:00"), "12:00")).toBe(false);
  });
});

it("there are at most 11", () => {
  let drafts: TimeDraft[] = [];
  for (let i = 0; i < 11; i++) drafts = withNewDraft(drafts)!;
  expect(new Set(drafts.map((one) => one.key)).size).toBe(11);
  expect(withNewDraft(drafts)).toBeNull();
});

describe("descriptions", () => {
  const start = new Date(teeth.startTime);
  const said = (rule: RecurrenceRule) => describeRecurrence(rule, start).replace(/\s/gu, " ");
  it("name the times in order, with the days, the interval and the end", () => {
    expect(said(daily(["21:15", "06:00"]))).toBe("Repeats every day at 6:00 AM, 7:30 AM and 9:15 PM");
    const until = ny("2027-07-01T23:59:59");
    expect(said(daily(["21:15"], { freq: "WEEKLY", interval: 2, byDay: ["MO", "TH"], until }))).toBe(
      "Repeats every 2 weeks on Monday and Thursday at 7:30 AM and 9:15 PM until Jul 1, 2027"
    );
    expect(said(daily(["21:15"], { freq: "MONTHLY", byDay: ["MO"], bySetPos: [1] }))).toBe(
      "Repeats every month on the first Monday at 7:30 AM and 9:15 PM"
    );
  });
  it("name the time zone when it is another", () => {
    expect(said(daily(["21:15"], { tzid: "Europe/Paris" }))).toBe("Repeats every day at 1:30 PM and 9:15 PM (Europe/Paris time)");
  });
  it("leave the time out when there is only the start's", () => {
    expect(said({ freq: "DAILY", interval: 1, tzid: NEW_YORK })).toBe("Repeats every day");
  });
});
