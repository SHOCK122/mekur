import { describe, expect, it } from "vitest";
import {
  columnFades,
  DAY_FROM_DAY_PX,
  FADE_ZOOM,
  labelsStandAlone,
  limitedDrag,
  MAX_DRAG_PER_SECOND_MS,
  MAX_YEAR_DRAG_PER_SECOND_MS,
  MIN_BESIDE_LABELS_PX,
  MIN_EVENTS_PX,
  MONTH_FROM_DAY_PX,
  monthGoesWithDay,
  TIME_FROM_DAY_PX,
  unitsLater,
  valuesAround,
} from "../src/lib/timeColumns.js";
import { isHalfFaded, labelCurve, READABLE_TEXT } from "../src/lib/timelineLabels.js";

const DAY = 86_400_000;
const at = (iso: string) => Temporal.ZonedDateTime.from(iso).epochMilliseconds;
const days = (iso: string, zone: string, unit: "day" | "month" | "year" = "day", neighbours = 2) =>
  valuesAround(unit, at(`${iso}[${zone}]`), zone, neighbours).map(({ ms }) =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDateTime().toString({ smallestUnit: "minute" })
  );

describe("how far in each column is", () => {
  const curve = (dayPx: number) => columnFades(DAY / dayPx).map(({ strength }) => labelCurve(strength));
  it("goes from all to none, one at a time, while zooming out", () => {
    const from = [TIME_FROM_DAY_PX, DAY_FROM_DAY_PX, MONTH_FROM_DAY_PX];
    from.forEach((px, i) => {
      const before = Array(i).fill(0);
      const after = Array(2 - i).fill(1);
      expect(curve(px)).toEqual([...before, 0, ...after]);
      const [now] = curve(px * FADE_ZOOM ** 0.5).slice(i);
      expect(now).toBeGreaterThan(0.3);
      expect(now).toBeLessThan(0.7);
      expect(curve(px * FADE_ZOOM * 1.001)[i]).toBeGreaterThanOrEqual(READABLE_TEXT);
    });
    for (let px = 5000; px > 0.1; px /= 1.01) {
      const halfway = columnFades(DAY / px).filter(({ strength }) => isHalfFaded(strength));
      expect(halfway.length).toBeLessThanOrEqual(1);
    }
  });
  it("never jumps", () => {
    let last = curve(5000);
    for (let px = 5000; px > 0.1; px /= 1.002) {
      const next = curve(px);
      next.forEach((value, i) => expect(Math.abs(value - last[i]!)).toBeLessThan(0.03));
      last = next;
    }
  });
});

describe("where the month goes", () => {
  it("is with the day when its own column would leave too little room", () => {
    const widths = { time: 60, labels: 80, day: 34, month: 40 };
    expect(monthGoesWithDay(widths, MIN_EVENTS_PX + 154)).toBe(false);
    expect(monthGoesWithDay(widths, MIN_EVENTS_PX + 153)).toBe(true);
  });
});

describe("the labels", () => {
  it("stand alone when the day beside them would leave next to nothing", () => {
    const widths = { labels: 160, day: 58 };
    expect(labelsStandAlone(widths, MIN_BESIDE_LABELS_PX + 218)).toBe(false);
    expect(labelsStandAlone(widths, MIN_BESIDE_LABELS_PX + 217)).toBe(true);
  });
});

describe("dragging", () => {
  it("goes at most 7 days a second, or 7 weeks for years, and drops the rest", () => {
    expect(MAX_DRAG_PER_SECOND_MS).toBe(7 * DAY);
    expect(MAX_YEAR_DRAG_PER_SECOND_MS).toBe(49 * DAY);
    for (const column of ["time", "day", "month"] as const) {
      expect(limitedDrag(column, 30 * DAY, 100)).toBeCloseTo(0.7 * DAY);
      expect(limitedDrag(column, -30 * DAY, 50)).toBeCloseTo(-0.35 * DAY);
    }
    expect(limitedDrag("year", 300 * DAY, 100)).toBeCloseTo(4.9 * DAY);
    expect(limitedDrag("day", DAY / 10, 100)).toBe(DAY / 10);
  });
  it("doesn't make up for a pause", () => {
    expect(limitedDrag("day", 30 * DAY, 5000)).toBeCloseTo(0.7 * DAY);
  });
});

describe("a day, month or year later", () => {
  const later = (iso: string, unit: "day" | "month" | "year", by: number, zone = "Europe/Paris") =>
    Temporal.Instant.fromEpochMilliseconds(unitsLater(unit, at(`${iso}[${zone}]`), by, zone))
      .toZonedDateTimeISO(zone)
      .toPlainDateTime()
      .toString({ smallestUnit: "minute" });
  it("keeps the local time, also over a change of clocks", () => {
    expect(later("2026-03-28T12:00", "day", 1)).toBe("2026-03-29T12:00");
    expect(later("2026-10-25T12:00", "day", -1)).toBe("2026-10-24T12:00");
    expect(later("2026-12-31T12:00", "month", 2)).toBe("2027-02-28T12:00");
    expect(later("2028-02-29T12:00", "year", 1)).toBe("2029-02-28T12:00");
    // Cuba skips midnight on this day.
    expect(later("2026-03-07T00:00", "day", 1, "America/Havana")).toBe("2026-03-08T01:00");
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
