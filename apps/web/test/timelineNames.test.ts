import { describe, expect, it } from "vitest";
import { placeNames, type TimelineEntry } from "../src/lib/timelineNames.js";

const HEIGHT = 20;
const view = { startMs: 0, endMs: 1000, lengthPx: 500, direction: "forward" as const };
const entry = (id: string, startMs: number, rank = "m"): TimelineEntry => ({ id, startMs, rank, recurrenceId: new Date(startMs) });
const tops = (entries: TimelineEntry[], over: Partial<typeof view> | { direction: "reverse" } = {}) =>
  Object.fromEntries([...placeNames(entries, { ...view, ...over }, HEIGHT).placed].map(([id, p]) => [id, p.top]));

describe("placeNames", () => {
  it("puts a name level with its event's start", () => {
    expect(placeNames([entry("a", 400)], view, HEIGHT).placed.get("a")).toEqual({ top: 190, startPx: 200 });
    expect(tops([entry("a", 400)], { direction: "reverse" })).toEqual({ a: 290 });
  });

  it("moves names apart evenly, in time order", () => {
    expect(tops([entry("b", 401), entry("a", 400)])).toEqual({ a: 180.25, b: 200.25 });
    expect(tops([entry("a", 400), entry("b", 400), entry("far", 800)])).toEqual({ a: 180, b: 200, far: 390 });
  });

  it("keeps names inside the view, with those in progress first", () => {
    expect(tops([entry("soon", 10), entry("running", -5000), entry("earlier", -9000)])).toEqual({
      earlier: 0,
      running: 20,
      soon: 40,
    });
    expect(tops([entry("last", 1000), entry("before", 990)])).toEqual({ before: 460, last: 480 });
    expect(tops([entry("running", -5000), entry("soon", 10)], { direction: "reverse" })).toEqual({ soon: 460, running: 480 });
  });

  it("leaves out the lowest ranked when there is no room, but never the one in use", () => {
    const three = [entry("low", 100, "a"), entry("high", 200, "z"), entry("mid", 300, "m")];
    const small = { ...view, lengthPx: 45 };
    const without = (keep: string | null) => placeNames(three, small, HEIGHT, keep);
    expect([...without(null).placed.keys()]).toEqual(["high", "mid"]);
    expect(without(null).leftOut).toBe(1);
    expect([...without("low").placed.keys()]).toEqual(["low", "high"]);
    expect(placeNames(three, { ...view, lengthPx: 10 }, HEIGHT)).toEqual({ placed: new Map(), leftOut: 3 });
  });

  it("never overlaps names or changes their order, however crowded", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 300; round++) {
      const entries = Array.from({ length: Math.floor(random() * 40) }, (_, i) =>
        entry(`e${i}`, random() * random() * 1200 - 100, String(random()))
      );
      const direction = round % 2 ? ("forward" as const) : ("reverse" as const);
      const { placed, leftOut } = placeNames(entries, { ...view, direction }, HEIGHT);
      expect(placed.size + leftOut).toBe(entries.length);
      expect(placed.size).toBe(Math.min(entries.length, 25));
      const down = [...placed.values()];
      down.forEach(({ top, startPx }, i) => {
        expect(top).toBeGreaterThanOrEqual(0);
        expect(top + HEIGHT).toBeLessThanOrEqual(500 + 1e-6);
        if (i === 0) return;
        expect(top - down[i - 1]!.top).toBeGreaterThanOrEqual(HEIGHT - 1e-6);
        expect(startPx).toBeGreaterThanOrEqual(down[i - 1]!.startPx);
      });
    }
  });
});
