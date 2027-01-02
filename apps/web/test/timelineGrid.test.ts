import { describe, expect, it } from "vitest";
import { calendarUnits, clockTimes, fadeStrength, GRID_LEVELS, gridLines, type GridView } from "../src/lib/timelineGrid.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NY = "America/New_York";
const at = (iso: string) => Date.parse(iso);
const local = (times: number[], timeZone: string) =>
  times.map((ms) =>
    Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).toString({ smallestUnit: "minute", timeZoneName: "never" })
  );

describe("fadeStrength", () => {
  it.each([
    [47.9, 0],
    [48, 0],
    [54, 0.25],
    [60, 0.5],
    [72, 1],
    [500, 1],
  ])("at %s px is %s", (px, strength) => expect(fadeStrength(px)).toBeCloseTo(strength));
});

describe("clockTimes", () => {
  it("skips a reading that doesn't exist when clocks go forward", () => {
    const night = [at("2025-03-09T00:00-05:00"), at("2025-03-09T05:00-04:00")] as const;
    expect(local(clockTimes(HOUR, ...night, NY), NY)).toEqual([
      "2025-03-09T00:00-05:00",
      "2025-03-09T01:00-05:00",
      "2025-03-09T03:00-04:00",
      "2025-03-09T04:00-04:00",
      "2025-03-09T05:00-04:00",
    ]);
    expect(local(clockTimes(6 * HOUR, night[0], night[0] + DAY, NY), NY)).toEqual([
      "2025-03-09T00:00-05:00",
      "2025-03-09T06:00-04:00",
      "2025-03-09T12:00-04:00",
      "2025-03-09T18:00-04:00",
      "2025-03-10T00:00-04:00",
    ]);
  });

  it("has a reading twice when clocks go back", () => {
    expect(local(clockTimes(HOUR, at("2025-11-02T00:00-04:00"), at("2025-11-02T03:00-05:00"), NY), NY)).toEqual([
      "2025-11-02T00:00-04:00",
      "2025-11-02T01:00-04:00",
      "2025-11-02T01:00-05:00",
      "2025-11-02T02:00-05:00",
      "2025-11-02T03:00-05:00",
    ]);
  });

  it("has a repeated midnight once at steps longer than an hour, wherever the view starts", () => {
    // Havana goes back from 01:00 to 00:00 on 2025-11-02.
    const zone = "America/Havana";
    const second = at("2025-11-02T00:00-05:00");
    expect(clockTimes(HOUR, second - HOUR, second + HOUR, zone)).toEqual([second - HOUR, second, second + HOUR]);
    expect(clockTimes(12 * HOUR, second - HOUR, second + HOUR, zone)).toEqual([second - HOUR]);
    expect(clockTimes(12 * HOUR, second - 1000, second + HOUR, zone)).toEqual([]);
  });

  it("follows a change of half an hour", () => {
    // Lord Howe goes from 02:00 to 02:30 on 2025-10-05.
    const zone = "Australia/Lord_Howe";
    expect(local(clockTimes(HOUR, at("2025-10-05T01:00+10:30"), at("2025-10-05T04:00+11:00"), zone), zone)).toEqual([
      "2025-10-05T01:00+10:30",
      "2025-10-05T03:00+11:00",
      "2025-10-05T04:00+11:00",
    ]);
  });

  it("gives the same lines however the view moves over a change", () => {
    const from = at("2025-11-01T00:00-04:00");
    const all = clockTimes(HOUR, from, from + 3 * DAY, NY);
    for (let start = from + 2 * DAY; start >= from; start -= 17 * 60_000) {
      expect(clockTimes(HOUR, start, start + 5 * HOUR, NY)).toEqual(
        all.filter((ms) => ms >= start && ms <= start + 5 * HOUR)
      );
    }
  });
});

describe("calendarUnits", () => {
  it.each([
    ["America/Havana", "2025-03-08T12:00-05:00", "2025-03-09T01:00-04:00"],
    ["Africa/Cairo", "2025-04-24T12:00+02:00", "2025-04-25T01:00+03:00"],
  ])("starts a day without a midnight at its first moment (%s)", (zone, noonBefore, first) => {
    expect(local(calendarUnits("day", at(noonBefore), at(noonBefore) + DAY, zone), zone)).toEqual([first]);
  });

  it("finds midnights on both sides of a clock change", () => {
    const starts = calendarUnits("day", at("2025-03-09T00:00-05:00"), at("2025-03-11T00:00-04:00"), NY);
    expect(starts.slice(1).map((ms, i) => (ms - starts[i]!) / HOUR)).toEqual([23, 24]);
  });

  it("finds the starts of months, years and decades", () => {
    const [from, to] = [at("2027-11-15T00:00Z"), at("2031-02-15T00:00Z")];
    expect(local(calendarUnits("month", from, at("2028-03-01T00:00Z"), "UTC"), "UTC").map((s) => s.slice(0, 10))).toEqual([
      "2027-12-01",
      "2028-01-01",
      "2028-02-01",
      "2028-03-01",
    ]);
    expect(calendarUnits("year", from, to, "UTC").map((ms) => new Date(ms).getUTCFullYear())).toEqual([2028, 2029, 2030, 2031]);
    expect(calendarUnits("decade", from, to, "UTC").map((ms) => new Date(ms).getUTCFullYear())).toEqual([2030]);
  });
});

describe("gridLines", () => {
  const view = (hours: number, extra: Partial<GridView> = {}): GridView => ({
    startMs: at("2027-01-05T00:00-05:00"),
    endMs: at("2027-01-05T00:00-05:00") + hours * HOUR,
    lengthPx: 800,
    direction: "forward",
    timeZone: NY,
    ...extra,
  });
  const ids = (v: GridView) => gridLines(v).map((l) => l.level.id);
  /** The hours that put a level's lines `px` apart. */
  const hoursFor = (levelHours: number, px: number) => (levelHours * 800) / px;

  it("shows the finest level that fits and all coarser ones", () => {
    expect(ids(view(24))).toEqual(["six-hours", "half-day", "day", "month", "year", "decade"]);
    expect(ids(view(1))).toEqual(["quarter", "hour", "six-hours", "half-day", "day", "month", "year", "decade"]);
    expect(ids(view(365 * 24))).toEqual(["month", "year", "decade"]);
    expect(ids(view(13 * 365.25 * 24))).toEqual(["year", "decade"]);
    expect(ids(view(13 * 365.25 * 24, { lengthPx: 300 }))).toEqual(["decade"]);
  });

  it.each([
    [47.9, undefined],
    [48, undefined],
    [54, 0.25],
    [60, 0.5],
    [72, 1],
  ])("fades a level in with the zoom: at %s px", (px, strength) => {
    for (const [id, hours] of [["hour", 1], ["day", 24]] as const) {
      const level = gridLines(view(hoursFor(hours, px))).find((l) => l.level.id === id);
      if (strength === undefined) expect(level).toBeUndefined();
      else expect(level!.strength).toBeCloseTo(strength);
    }
  });

  it("never changes a level's strength by more than the zoom does", () => {
    let before = new Map<string, number>();
    for (let hours = 7 * 24; hours > 1; hours *= 0.99) {
      const now = new Map<string, number>(gridLines(view(hours)).map((l) => [l.level.id, l.strength]));
      if (before.size) for (const { id } of GRID_LEVELS) {
        expect(Math.abs((now.get(id) ?? 0) - (before.get(id) ?? 0))).toBeLessThan(0.035);
      }
      before = now;
    }
  });

  it("draws only the strongest of lines that coincide", () => {
    const levels = gridLines(view(24));
    const all = levels.flatMap((l) => l.lines.map((line) => line.ms));
    expect(new Set(all).size).toBe(all.length);
    const of = (id: string) => levels.find((l) => l.level.id === id)!.lines.map((l) => l.position);
    expect(of("day")).toEqual([0, 800]);
    expect(of("half-day")).toEqual([400]);
    expect(of("six-hours")).toEqual([200, 600]);
  });

  it("mirrors the lines when time runs the other way", () => {
    const positions = (v: GridView) => gridLines(v).flatMap((l) => l.lines.map((line) => Math.round(line.position)));
    const back = positions(view(30, { direction: "reverse" }));
    expect(back.sort((a, b) => a - b)).toEqual(positions(view(30)).map((p) => 800 - p).sort((a, b) => a - b));
  });

  it("draws coarser levels thicker and darker than finer ones", () => {
    for (let hours = 1 / 60; hours < 13 * 365 * 24; hours *= 1.3) {
      const seen = gridLines(view(hours, { lengthPx: 1900 })).filter((l) => l.lines.length > 0);
      for (const [i, coarser] of seen.slice(1).entries()) {
        const finer = seen[i]!;
        expect(coarser.width).toBeGreaterThan(finer.width + 0.2);
        expect(coarser.shade).toBeGreaterThanOrEqual(finer.shade);
      }
    }
  });

  it("keeps the finest level thin at every zoom", () => {
    for (let hours = 1 / 60; hours < 13 * 365 * 24; hours *= 1.1) {
      const finest = gridLines(view(hours)).at(0)!;
      expect(finest.width).toBeLessThan(finest.level.clock ? 2.6 : 3);
    }
  });

  it("only returns lines in view, whatever the zoom", () => {
    for (let hours = 1 / 60; hours < 13 * 365 * 24; hours *= 1.7) {
      const lines = gridLines(view(hours, { lengthPx: 1900 })).flatMap((l) => l.lines);
      expect(lines.length).toBeLessThan(90);
      for (const { position } of lines) {
        expect(position).toBeGreaterThanOrEqual(0);
        expect(position).toBeLessThanOrEqual(1900);
      }
    }
  });
});
