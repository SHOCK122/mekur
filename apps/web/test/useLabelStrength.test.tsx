import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useLabelStrength } from "../src/hooks/useLabelStrength.js";
import { GRID_LEVELS, type GridLevelLines } from "../src/lib/timelineGrid.js";

const level = (strength: number): GridLevelLines => ({
  level: GRID_LEVELS.find((l) => l.id === "hour")!,
  strength,
  spacing: 70,
  width: 1,
  shade: 1,
  lines: [],
});

describe("useLabelStrength", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  function start(strength: number, reduce = false) {
    vi.stubGlobal("matchMedia", () => ({ matches: reduce }));
    const hook = renderHook(({ s }) => useLabelStrength([level(s)])(level(s)), { initialProps: { s: strength } });
    return { text: () => hook.result.current, zoom: (s: number) => hook.rerender({ s }) };
  }

  it.each([
    [0.87, 0],
    [0.88, 0.95],
  ])("finishes a label left half-faded at %s", (line, rest) => {
    const { text } = start(line);
    const faded = text();
    expect(faded).toBeGreaterThan(0.1);
    expect(faded).toBeLessThan(0.9);
    pass(140);
    expect(text()).toBe(faded);
    pass(100);
    expect(Math.abs(text() - rest)).toBeLessThan(Math.abs(faded - rest));
    expect(text()).not.toBe(rest);
    pass(120);
    expect(text()).toBe(rest);
  });

  it("waits while the zoom goes on", () => {
    const { text, zoom } = start(0.86);
    for (const s of [0.865, 0.87, 0.875, 0.88]) {
      pass(100);
      zoom(s);
    }
    expect(text()).toBeCloseTo(0.619, 2);
    pass(400);
    expect(text()).toBe(0.95);
  });

  it("doesn't jump when zooming again, also while it is settling", () => {
    const { text, zoom } = start(0.88);
    pass(400);
    zoom(0.8795);
    expect(text()).toBeGreaterThan(0.9);
    pass(220);
    const between = text();
    zoom(0.8796);
    expect(Math.abs(text() - between)).toBeLessThan(0.03);
    zoom(0.84);
    expect(text()).toBe(0);
    zoom(0.875);
    expect(text()).toBeCloseTo(0.48);
  });

  it("has no fade with reduced motion", () => {
    const { text, zoom } = start(0.899, true);
    expect(text()).toBe(0);
    zoom(0.9);
    expect(text()).toBe(1);
  });
});
