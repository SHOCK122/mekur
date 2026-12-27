import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useZoom } from "../src/hooks/useZoom.js";

const HOUR = 3600;

function motion(reduce: boolean) {
  vi.stubGlobal("matchMedia", () => ({ matches: reduce }));
}

describe("useZoom", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it("moves smoothly to where a press leads, and names it at once", () => {
    motion(false);
    const { result } = renderHook(() => useZoom(8 * HOUR));
    act(() => result.current.zoomSmoothlyBy(2));
    expect(result.current.targetSeconds).toBe(16 * HOUR);
    const seen = [result.current.spanSeconds];
    for (let i = 0; i < 20; i++) {
      pass(16);
      seen.push(result.current.spanSeconds);
    }
    expect(seen[0]).toBe(8 * HOUR);
    expect(seen.at(-1)).toBe(16 * HOUR);
    // Always forward, and never a jump: a press doubles the span.
    const ratios = seen.slice(1).map((s, i) => s / seen[i]!);
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...ratios)).toBeLessThan(1.25);
    expect(new Set(seen).size).toBeGreaterThan(8);
  });

  it("goes further when pressed again on the way, and back again", () => {
    motion(false);
    const { result } = renderHook(() => useZoom(8 * HOUR));
    act(() => result.current.zoomSmoothlyBy(2));
    pass(50);
    act(() => result.current.zoomSmoothlyBy(2));
    pass(50);
    const between = result.current.spanSeconds;
    expect(between).toBeGreaterThan(8 * HOUR);
    expect(between).toBeLessThan(32 * HOUR);
    act(() => result.current.zoomSmoothlyBy(0.5));
    expect(result.current.spanSeconds).toBe(between);
    pass(400);
    expect(result.current.spanSeconds).toBe(16 * HOUR);
  });

  it("lets the wheel take over from where the view is", () => {
    motion(false);
    const { result } = renderHook(() => useZoom(8 * HOUR));
    act(() => result.current.zoomSmoothlyBy(2));
    pass(50);
    const between = result.current.spanSeconds;
    act(() => result.current.zoomBy(1.1));
    expect(result.current.spanSeconds).toBeCloseTo(between * 1.1);
    pass(400);
    expect(result.current.spanSeconds).toBeCloseTo(between * 1.1);
  });

  it("doesn't animate with reduced motion", () => {
    motion(true);
    const { result } = renderHook(() => useZoom(8 * HOUR));
    act(() => result.current.zoomSmoothlyBy(0.5));
    expect(result.current.spanSeconds).toBe(4 * HOUR);
  });

  it("stops at the largest and smallest span", () => {
    motion(false);
    const { result } = renderHook(() => useZoom(90));
    for (let i = 0; i < 3; i++) act(() => result.current.zoomSmoothlyBy(0.5));
    pass(400);
    expect(result.current.spanSeconds).toBe(60);
  });
});
