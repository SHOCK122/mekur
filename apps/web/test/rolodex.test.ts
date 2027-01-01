import { describe, expect, it } from "vitest";
import { indexAt, inTimeOrder, rolodexRows, ROWS_BEYOND, spotAt, timeAt, wheelSteps, type WheelSum } from "../src/lib/rolodex.js";

const entries = [0, 100, 100, 100, 400, 1000].map((startMs, i) => ({ key: "abcdef"[i]!, startMs }));

describe("the place in the list", () => {
  it("puts starts in time order, and those at the same time always alike", () => {
    expect(inTimeOrder([...entries].reverse())).toEqual(entries);
  });

  it("goes both ways between a place and a time, also among equal starts", () => {
    for (let index = 0; index <= 5; index += 0.25) {
      expect(indexAt(entries, timeAt(entries, index), spotAt(entries, index))).toBeCloseTo(index, 9);
    }
  });

  it("is between the starts around the time when nothing was chosen", () => {
    expect(indexAt(entries, -50, null)).toBe(0);
    expect(indexAt(entries, 50, null)).toBe(0.5);
    expect(indexAt(entries, 250, null)).toBe(3.5);
    expect(indexAt(entries, 5000, null)).toBe(5);
  });

  it("lets go of what was chosen once the view is elsewhere, or it is gone", () => {
    expect(indexAt(entries, 400, { key: "b", fraction: 0 })).toBe(4);
    expect(indexAt(entries, 400, { key: "z", fraction: 0 })).toBe(4);
  });
});

describe("the rows", () => {
  const view = { startMs: 0, endMs: 1000, lengthPx: 200, takenPx: 0 };
  const many = Array.from({ length: 1000 }, (_, i) => ({ key: String(i).padStart(4, "0"), startMs: i }));

  it("have the chosen one in the middle, the rest around it by one line each, in both directions", () => {
    const down = rolodexRows(entries, 2, { ...view, direction: "forward" }, 20);
    expect(down.map((row) => row.top)).toEqual([50, 70, 90, 110, 130, 150]);
    expect(down.map((row) => row.startPx)).toEqual([0, 20, 20, 20, 80, 200]);
    const up = rolodexRows(entries, 2, { ...view, direction: "reverse" }, 20);
    expect(up.map((row) => row.top)).toEqual([130, 110, 90, 70, 50, 30]);
    expect(up.map((row) => row.startPx)).toEqual([200, 180, 180, 180, 120, 0]);
  });

  it("are only those near the visible part", () => {
    const rows = rolodexRows(many, 500, { ...view, direction: "forward" }, 20);
    expect(rows.filter((row) => row.shown)).toHaveLength(9);
    expect(rows).toHaveLength(9 + 2 * ROWS_BEYOND + 2);
    expect(rolodexRows(many, 0, { ...view, direction: "forward" }, 20)[0]).toMatchObject({ entry: many[0], top: 90 });
  });

  it("leave room at the past edge for what is in progress", () => {
    const shown = (direction: "forward" | "reverse") =>
      rolodexRows(many, 500, { ...view, takenPx: 40, direction }, 20).filter((row) => row.shown);
    expect(Math.min(...shown("forward").map((row) => row.top))).toBeGreaterThanOrEqual(40);
    expect(Math.max(...shown("reverse").map((row) => row.top))).toBeLessThanOrEqual(140);
  });
});

describe("the wheel", () => {
  const turn = (deltas: number[], deltaMode = 0, apart = 16) => {
    let sum: WheelSum = { px: 0, at: 0 };
    return deltas.map((deltaY, i) => {
      const result = wheelSteps(sum, { deltaY, deltaMode, timeStamp: 1000 + i * apart });
      sum = result.sum;
      return result.steps;
    });
  };

  it("moves one for each notch, however far that is", () => {
    for (const notch of [53, 100, 120, 240]) expect(turn([notch, notch, -notch])).toEqual([1, 1, -1]);
    expect(turn([3, 1, -3], 1)).toEqual([1, 1, -1]);
  });

  it("adds up small movements", () => {
    const steps = turn(Array(50).fill(4));
    expect(steps.reduce<number>((a, b) => a + b, 0)).toBe(4);
  });

  it("starts again after a pause, or in the other direction", () => {
    expect(turn([40, 40], 0, 400)).toEqual([0, 0]);
    expect(turn([40, -20, -20, -20])).toEqual([0, 0, 0, -1]);
  });
});
