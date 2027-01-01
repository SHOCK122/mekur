import { describe, expect, it } from "vitest";
import {
  changesToSave,
  deadlineAfter,
  deadlineFromInput,
  deadlineText,
  deadlineToInput,
  dueAt,
  dueDaysLater,
  nearestDueDay,
  timelineItems,
} from "../src/lib/deadline.js";

const NY = "America/New_York";
const reads = (at: Date | string, timeZone: string) =>
  Temporal.Instant.from(typeof at === "string" ? at : at.toISOString())
    .toZonedDateTimeISO(timeZone)
    .toPlainDateTime()
    .toString({ smallestUnit: "minute" });

describe("a deadline without a time", () => {
  it("is a minute before its day ends, wherever it is viewed", () => {
    for (const zone of ["UTC", NY, "Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kathmandu"]) {
      expect(reads(dueAt("2027-01-14", zone), zone), zone).toBe("2027-01-14T23:59");
    }
  });

  it("is at the end of its day when clocks change, also at midnight", () => {
    // 23 and 25 hours long.
    for (const day of ["2027-03-14", "2027-11-07"]) expect(reads(dueAt(day, NY), NY)).toBe(`${day}T23:59`);
    // The day after has no midnight: its clocks go from 0:00 to 1:00.
    const cairo = "Africa/Cairo";
    expect(reads(dueAt("2027-04-29", cairo), cairo)).toBe("2027-04-29T23:59");
    expect(dueAt("2027-04-29", cairo).getTime() + 60_000).toBe(
      Temporal.PlainDate.from("2027-04-30").toZonedDateTime(cairo).epochMilliseconds
    );
  });

  it("goes to the nearest end of a day when it is dragged", () => {
    const from = dueAt("2027-03-13", NY).getTime();
    const moved = (hours: number) => reads(nearestDueDay(new Date(from + hours * 3_600_000).toISOString(), NY), NY);
    expect(moved(0)).toBe("2027-03-13T23:59");
    expect(moved(11)).toBe("2027-03-13T23:59");
    // The 14th has 23 hours.
    expect(moved(12)).toBe("2027-03-14T23:59");
    expect(moved(23)).toBe("2027-03-14T23:59");
    expect(moved(-11)).toBe("2027-03-13T23:59");
    expect(moved(-13)).toBe("2027-03-12T23:59");
  });

  it("moves by whole days, across clock changes", () => {
    const from = dueAt("2027-03-13", NY).toISOString();
    expect(reads(dueDaysLater(from, 1, NY), NY)).toBe("2027-03-14T23:59");
    expect(reads(dueDaysLater(from, 30, NY), NY)).toBe("2027-04-12T23:59");
    expect(reads(dueDaysLater(from, -14, NY), NY)).toBe("2027-02-27T23:59");
  });
});

it("a deadline with a time is that instant", () => {
  expect(dueAt("2027-01-14T16:00:00.000Z", NY).toISOString()).toBe("2027-01-14T16:00:00.000Z");
});

it("says it in few words, with a year only when it is another one", () => {
  const year = new Date().getFullYear();
  expect(deadlineText(`${year}-07-14`, "en-GB")).toMatch(/^by \w{3},? 14 Jul$/);
  expect(deadlineText("2031-07-14", "en-GB")).toMatch(/^by Mon,? 14 Jul 2031$/);
  expect(deadlineText(new Date(year, 6, 14, 17, 5).toISOString(), "en-GB")).toMatch(/^by \w{3},? 14 Jul(,| at) 17:05$/);
});

it("goes into the form's fields and back", () => {
  const time = new Date(2027, 0, 14, 17, 5).toISOString();
  expect(deadlineToInput("2027-01-14")).toEqual({ date: "2027-01-14", time: "" });
  expect(deadlineToInput(time)).toEqual({ date: "2027-01-14", time: "17:05" });
  expect(deadlineFromInput({ date: "2027-01-14", time: "" })).toBe("2027-01-14");
  expect(deadlineFromInput({ date: "2027-01-14", time: "17:05" })).toBe(time);
  expect(deadlineFromInput({ date: "", time: "17:05" })).toBeUndefined();
});

describe("a deadline after each start", () => {
  const at = (text: string, zone: string) => new Date(Temporal.PlainDateTime.from(text).toZonedDateTime(zone).epochMilliseconds);

  it("is a day, or a time on that day", () => {
    const monday = at("2027-01-04T08:00", NY);
    expect(deadlineAfter({ days: 2 }, monday, NY)).toBe("2027-01-06");
    expect(deadlineAfter({ days: 0 }, monday, NY)).toBe("2027-01-04");
    expect(reads(deadlineAfter({ days: 2, time: "17:00" }, monday, NY), NY)).toBe("2027-01-06T17:00");
    expect(deadlineAfter({ minutes: 90 }, monday, NY)).toBe(at("2027-01-04T09:30", NY).toISOString());
  });

  it("keeps its local time when clocks change", () => {
    // They do on 14 March 2027.
    expect(reads(deadlineAfter({ days: 2, time: "17:00" }, at("2027-03-13T08:00", NY), NY), NY)).toBe("2027-03-15T17:00");
    // 2:30 doesn't exist then.
    expect(reads(deadlineAfter({ days: 1, time: "02:30" }, at("2027-03-13T08:00", NY), NY), NY)).toBe("2027-03-14T03:30");
  });

  it("isn't before the start of one that was moved to later that day", () => {
    const start = at("2027-01-04T18:00", NY);
    expect(deadlineAfter({ days: 0, time: "17:00" }, start, NY)).toBe(start.toISOString());
  });
});

describe("on the timeline", () => {
  const item = (more: object) => ({ id: "e", title: "Card", canEdit: true, ...more });

  it("only what has a start or a deadline, at its start if it has one", () => {
    const start = "2027-01-04T09:00:00.000Z";
    const both = item({ startTime: start, deadline: "2027-01-14" });
    const [first, second, ...rest] = timelineItems([item({}), both, item({ deadline: "2027-01-14" })]);
    expect(rest).toEqual([]);
    expect(first).toBe(both);
    expect(second).toMatchObject({ due: "day", startTime: dueAt("2027-01-14").toISOString() });
  });

  it("a move changes the deadline, and keeps it without a time", () => {
    const [day, time] = timelineItems([
      item({ deadline: "2027-01-14" }),
      item({ deadline: "2027-01-14T16:00:00.000Z" }),
    ]);
    const startTime = dueAt("2027-01-20").toISOString();
    expect(changesToSave(day!, { startTime, rank: "b" })).toEqual({ deadline: "2027-01-20", rank: "b" });
    expect(changesToSave(time!, { startTime })).toEqual({ deadline: startTime });
    expect(changesToSave(day!, { rank: "b" })).toEqual({ rank: "b" });
    // Neither can be stored.
    for (const year of ["+010000", "-000001"]) {
      for (const which of [day!, time!]) {
        expect(changesToSave(which, { startTime: `${year}-01-05T12:00:00.000Z`, rank: "b" })).toEqual({ rank: "b" });
      }
    }
  });
});
