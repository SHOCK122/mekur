import { describe, expect, it } from "vitest";
import { columnsAt, columnsThatFit, MIN_EVENTS_PX, DAY_FROM_DAY_PX, MONTH_FROM_DAY_PX, TIME_FROM_DAY_PX, valuesAround } from "../src/lib/timeColumns.js";

const DAY = 86_400_000;
const at = (iso: string) => Temporal.ZonedDateTime.from(iso).epochMilliseconds;
const days = (iso: string, zone: string, unit: "day" | "month" | "year" = "day", neighbours = 2) =>
  valuesAround(unit, at(`${iso}[${zone}]`), zone, neighbours).map(({ ms }) =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDateTime().toString({ smallestUnit: "minute" })
  );

describe("which columns there are", () => {
  it("goes from the time to only the year while zooming out", () => {
    expect(columnsAt(DAY / 5000)).toEqual(["time", "day", "month"]);
    expect(columnsAt(DAY / TIME_FROM_DAY_PX)).toEqual(["time", "day", "month"]);
    expect(columnsAt(DAY / (TIME_FROM_DAY_PX - 1))).toEqual(["day", "month"]);
    expect(columnsAt(DAY / (DAY_FROM_DAY_PX - 0.1))).toEqual(["month"]);
    expect(columnsAt(DAY / (MONTH_FROM_DAY_PX - 0.1))).toEqual(["year"]);
  });
});

describe("which columns fit", () => {
  const widths = { time: 60, day: 34, month: 40, year: 36 };
  const fitting = (room: number, dayPx = 200) => columnsThatFit(columnsAt(DAY / dayPx), widths, MIN_EVENTS_PX + room);
  it("folds the month into the day first, and then goes without the time", () => {
    expect(fitting(134)).toEqual(["time", "day", "month"]);
    expect(fitting(133)).toEqual(["time", "day"]);
    expect(fitting(93)).toEqual(["day"]);
    expect(fitting(0)).toEqual(["day"]);
    expect(fitting(73, 20)).toEqual(["day"]);
  });
  it("keeps a month or a year that is alone", () => {
    expect(fitting(0, 2)).toEqual(["month"]);
    expect(fitting(0, 0.1)).toEqual(["year"]);
  });
});

describe("the values around the middle", () => {
  it("are the day, month or year there, with those before and after", () => {
    expect(days("2026-12-31T23:59", "Europe/Paris")).toEqual([
      "2026-12-29T00:00",
      "2026-12-30T00:00",
      "2026-12-31T00:00",
      "2027-01-01T00:00",
      "2027-01-02T00:00",
    ]);
    expect(days("2027-01-31T12:00", "Europe/Paris", "month", 1)).toEqual([
      "2026-12-01T00:00",
      "2027-01-01T00:00",
      "2027-02-01T00:00",
    ]);
    expect(days("2027-01-01T00:00", "Europe/Paris", "year", 1)).toEqual([
      "2026-01-01T00:00",
      "2027-01-01T00:00",
      "2028-01-01T00:00",
    ]);
  });

  it("start when the day does, also when the clocks skip midnight or repeat it", () => {
    // Cuba: midnight is skipped in March, and comes twice in November.
    expect(days("2026-03-08T12:00", "America/Havana", "day", 1)).toEqual([
      "2026-03-07T00:00",
      "2026-03-08T01:00",
      "2026-03-09T00:00",
    ]);
    const [, first, next] = valuesAround("day", at("2026-11-01T12:00[America/Havana]"), "America/Havana", 1);
    expect(next!.ms - first!.ms).toBe(25 * 3_600_000);
  });

  it("leave out a day that a zone skipped", () => {
    // Samoa had no 30 December 2011.
    expect(days("2011-12-31T12:00", "Pacific/Apia", "day", 1)).toEqual([
      "2011-12-29T00:00",
      "2011-12-31T00:00",
      "2012-01-01T00:00",
    ]);
    expect(days("2011-12-29T12:00", "Pacific/Apia", "day", 1)).toEqual([
      "2011-12-28T00:00",
      "2011-12-29T00:00",
      "2011-12-31T00:00",
    ]);
  });
});
