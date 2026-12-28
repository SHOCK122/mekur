import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DecryptedEvent } from "../src/lib/events.js";
import { localDay, rowTimes, taskRows } from "../src/lib/taskList.js";

const deviceZone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "America/New_York";
});
afterAll(() => {
  if (deviceZone === undefined) delete process.env.TZ;
  else process.env.TZ = deviceZone;
});

const event = (id: string, start: string, end?: string, more: object = {}) =>
  ({
    id,
    title: id,
    startTime: new Date(start).toISOString(),
    endTime: end && new Date(end).toISOString(),
    canEdit: true,
    ...more,
  }) as DecryptedEvent;
const daily = { recurrence: { freq: "DAILY", interval: 1 } };

/** "title: times" for each row, on the day that `now` is in. */
function list(events: DecryptedEvent[], now = "2027-03-10T12:00") {
  const day = localDay(new Date(now));
  const timeOf = rowTimes(day, "en-GB");
  return taskRows(events, day).map((row) => `${row.title}: ${timeOf(row)}`);
}

describe("the local day", () => {
  const hours = (now: string) => {
    const { start, end } = localDay(new Date(now));
    return [start.getHours(), end.getHours(), (end.getTime() - start.getTime()) / 3_600_000];
  };
  it("runs from midnight to midnight, also when the clocks change", () => {
    expect(hours("2027-03-10T23:59:59")).toEqual([0, 0, 24]);
    expect(hours("2027-03-14T12:00")).toEqual([0, 0, 23]);
    expect(hours("2027-11-07T00:00")).toEqual([0, 0, 25]);
  });
});

describe("today's rows", () => {
  it("are what happens today, in time order", () => {
    expect(
      list([
        event("late", "2027-03-10T21:00", "2027-03-10T22:00"),
        event("yesterday", "2027-03-09T21:00", "2027-03-09T22:00"),
        event("pill", "2027-03-10T08:05"),
        event("tomorrow", "2027-03-11T00:00"),
        event("ended at midnight", "2027-03-09T23:00", "2027-03-10T00:00"),
        event("at midnight", "2027-03-10T00:00"),
        event("yesterday's moment", "2027-03-09T23:59"),
      ])
    ).toEqual(["at midnight: 00:00", "pill: 08:05", "late: 21:00 – 22:00"]);
  });

  it("only give times that are today's", () => {
    expect(
      list([
        event("trip", "2027-03-08T10:00", "2027-03-12T10:00"),
        event("holiday", "2027-03-10T00:00", "2027-03-11T00:00"),
        event("night shift", "2027-03-09T22:00", "2027-03-10T06:00"),
        event("next night shift", "2027-03-10T22:00", "2027-03-11T06:00"),
        event("until midnight", "2027-03-10T23:00", "2027-03-11T00:00"),
      ])
    ).toEqual([
      "trip: All day",
      "night shift: Until 06:00",
      "holiday: All day",
      "next night shift: From 22:00",
      "until midnight: 23:00 – 00:00",
    ]);
  });

  it("keep a continuous item after the day it started", () => {
    const events = [event("fever", "2027-03-08T10:00", undefined, { continuous: true })];
    expect(list(events, "2027-03-07T12:00")).toEqual([]);
    expect(list(events, "2027-03-08T12:00")).toEqual(["fever: From 10:00"]);
    expect(list(events, "2027-03-10T12:00")).toEqual(["fever: Ongoing"]);
  });

  it("have every repeat of today, without skipped ones, and moved ones where they are now", () => {
    const at = (time: string) => new Date(time).toISOString();
    const events = [
      event("water", "2027-03-01T06:00", undefined, { recurrence: { freq: "HOURLY", interval: 8 } }),
      event("gym", "2027-03-01T17:00", "2027-03-01T18:00", { ...daily, skippedOccurrences: [at("2027-03-10T17:00")] }),
      event("bins", "2027-03-01T19:00", undefined, {
        ...daily,
        occurrenceOverrides: [
          { occurrence: at("2027-03-10T19:00"), startTime: at("2027-03-12T19:00") },
          { occurrence: at("2027-03-11T19:00"), startTime: at("2027-03-10T09:00") },
        ],
      }),
    ];
    expect(list(events)).toEqual(["water: 06:00", "bins: 09:00", "water: 14:00", "water: 22:00"]);
  });

  it("have an identity that doesn't change when they move", () => {
    const day = localDay(new Date("2027-03-10T12:00"));
    const at = (time: string) => new Date(time).toISOString();
    const key = (more: object) => taskRows([event("a", "2027-03-10T09:00", undefined, { ...daily, ...more })], day)[0]!.key;
    const moved = { occurrenceOverrides: [{ occurrence: at("2027-03-10T09:00"), startTime: at("2027-03-10T15:00") }] };
    expect(key(moved)).toBe(key({}));
    const once = (start: string) => taskRows([event("a", start)], day)[0]!.key;
    expect(once("2027-03-10T15:00")).toBe(once("2027-03-10T09:00"));
  });

  it("don't depend on the order of the events", () => {
    const events = ["b", "a", "c"].map((id) => event(id, "2027-03-10T09:00"));
    expect(list(events)).toEqual(list([...events].reverse()));
  });
});
