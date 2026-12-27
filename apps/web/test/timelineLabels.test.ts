import { describe, expect, it } from "vitest";
import { gridLines, type GridView } from "../src/lib/timelineGrid.js";
import { LABEL_SPACE_PX, labelCurve, labelTexts, longestTexts, placeLabels, READABLE_TEXT, settledCurve } from "../src/lib/timelineLabels.js";

const HOUR = 3_600_000;
const NY = "America/New_York";
const at = (iso: string) => Date.parse(iso);
/** Without the narrow space some locales put before AM and PM. */
const plain = (text: string) => text.replace(/\s/g, " ");

describe("labelCurve", () => {
  it.each([
    [0.84, 0],
    [0.85, 0.01],
    [0.875, 0.48],
    [0.9, 0.95],
    [0.95, 0.975],
    [1, 1],
  ])("a line at %s has text at %s", (line, text) => expect(labelCurve(line)).toBeCloseTo(text, 6));

  it("is an S: slow at both ends and fast in the middle", () => {
    const rise = (from: number) => labelCurve(from + 0.005) - labelCurve(from);
    expect(rise(0.87)).toBeGreaterThan(3 * rise(0.85));
    expect(rise(0.87)).toBeGreaterThan(3 * rise(0.8949));
  });
});

describe("settledCurve", () => {
  const lines = Array.from({ length: 101 }, (_, i) => 0.85 + (i * 0.05) / 100);

  it.each([
    ["hidden", 0.86, 0],
    ["readable", 0.89, READABLE_TEXT],
    ["interrupted on its way", 0.88, 0.8],
  ])("continues from a label that settled %s, without a jump", (_name, line, text) => {
    const settled = { level: "hour", line, text } as const;
    expect(settledCurve(line, settled)).toBeCloseTo(text, 6);
    const values = lines.map((l) => settledCurve(l, settled));
    for (const [i, value] of values.slice(1).entries()) {
      expect(value).toBeGreaterThanOrEqual(values[i]! - 1e-9);
      expect(value - values[i]!).toBeLessThan(0.06);
    }
    // It meets the curve again at both ends.
    expect(values[0]).toBeLessThanOrEqual(0.02);
    expect(values.at(-1)).toBeCloseTo(READABLE_TEXT, 6);
  });
});

describe("labels", () => {
  const view = (start: string, hours: number, extra: Partial<GridView> = {}): GridView => ({
    startMs: at(start),
    endMs: at(start) + hours * HOUR,
    lengthPx: 800,
    direction: "forward",
    timeZone: NY,
    ...extra,
  });
  const place = (v: GridView, { locale = "en-US", width = 6, pin = 100 } = {}) => {
    const texts = labelTexts(v.timeZone, locale);
    const measure = (text: string) => text.length * width;
    const strength = (l: { strength: number }) => labelCurve(l.strength);
    const { labels, pinned } = placeLabels(gridLines(v), v, texts, strength, measure, longestTexts(texts, measure), pin);
    const sorted = [...labels].sort((a, b) => a.start - b.start);
    return { pinned, labels: sorted, texts: sorted.map((l) => plain(l.text)) };
  };

  it("uses the locale's clock and word order", () => {
    const night = view("2027-01-04T22:00-05:00", 9);
    expect(place(night, { locale: "en-US" }).texts).toEqual([
      "10:00 PM", "11:00 PM", "5 Tue", "1:00 AM", "2:00 AM", "3:00 AM", "4:00 AM", "5:00 AM", "6:00 AM",
    ]);
    expect(place(night, { locale: "en-GB" }).texts.slice(0, 4)).toEqual(["22:00", "23:00", "Tue 5", "1:00"]);
    expect(place(night, { locale: "de" }).texts.slice(0, 4)).toEqual(["22:00", "23:00", "Di., 5.", "1:00"]);
  });

  it("follows the clock on the nights it changes", () => {
    expect(place(view("2027-03-14T00:00-05:00", 4), { locale: "en-GB" }).texts.filter((t) => t.endsWith(":00"))).toEqual([
      "1:00", "3:00", "4:00",
    ]);
    expect(place(view("2027-11-07T00:00-04:00", 4), { locale: "en-GB" }).texts.filter((t) => t.endsWith(":00"))).toEqual([
      "1:00", "1:00", "2:00",
    ]);
  });

  it("says month, year and decade when zoomed far out", () => {
    expect(place(view("2026-10-15T00:00-04:00", 200 * 24)).texts).toEqual(["Dec", "2027", "Feb", "Mar", "Apr", "May"]);
    expect(place(view("2026-10-15T00:00-04:00", 9 * 366 * 24), { pin: 60 }).texts).toEqual([
      "2028", "2029", "2030", "2031", "2032", "2033", "2034", "2035",
    ]);
  });

  it("adds the month to the first of a month", () => {
    expect(place(view("2027-01-30T12:00-05:00", 5 * 24)).texts).toContain("Mon, Feb 1");
  });

  it("pins the earliest day only while no label says which day it is", () => {
    expect(place(view("2027-01-05T09:00-05:00", 8)).pinned).toBe(true);
    expect(place(view("2027-01-05T20:00-05:00", 8)).pinned).toBe(false);
    // The day's label is cut off at the end of the view.
    expect(place(view("2027-01-05T16:06-05:00", 8)).pinned).toBe(true);
    // It has begun to leave at the start.
    expect(place(view("2027-01-05T00:03-05:00", 8, { beforePx: 100 })).pinned).toBe(true);
  });

  it("drops the finest labels first when they don't fit", () => {
    const day = view("2027-01-05T00:00-05:00", 24);
    expect(place(day, { width: 6 }).texts).toEqual(["5 Tue", "6:00 AM", "12:00 PM", "6:00 PM"]);
    expect(place(day, { width: 27 }).texts).toEqual(["5 Tue", "12:00 PM"]);
  });

  it("keeps the same labels while panning, only zooming changes which fit", () => {
    // "10:00 PM" is longer than "9:00 PM", and comes into view on the way.
    const day = (start: number, width: number) =>
      place({ ...view("2027-01-05T00:00-05:00", 9), startMs: start, endMs: start + 9 * HOUR }, { width }).labels.some((l) => l.level === "hour");
    for (let width = 9; width < 12; width += 0.25) {
      const seen = Array.from({ length: 24 }, (_, h) => day(at("2027-01-05T00:00-05:00") + h * HOUR, width));
      expect(new Set(seen).size, `width ${width}`).toBe(1);
    }
  });

  it.each(["forward", "reverse"] as const)("never lets labels touch each other or the pinned day (%s)", (direction) => {
    for (let hours = 0.05; hours < 13 * 365 * 24; hours *= 1.13) {
      for (const width of [6, 12]) {
        const v = view("2027-01-05T09:20-05:00", hours, { direction, beforePx: 160, lengthPx: 310 });
        const { labels, pinned } = place(v, { width, pin: 17 * width });
        const boxes = labels.map((l) => [l.start, l.start + l.text.length * width] as const);
        if (pinned) boxes.unshift([LABEL_SPACE_PX, LABEL_SPACE_PX + 17 * width]);
        boxes.sort((a, b) => a[0] - b[0]);
        for (const [i, box] of boxes.slice(1).entries()) expect(box[0]).toBeGreaterThanOrEqual(boxes[i]![1] + LABEL_SPACE_PX);
      }
    }
  });
});
