import { useEffect, useReducer, useRef } from "react";
import { motionAllowed } from "../lib/motion.js";
import type { GridLevelLines } from "../lib/timelineGrid.js";
import {
  isHalfFaded,
  labelCurve,
  labelWithoutFade,
  READABLE_TEXT,
  settledCurve,
  type Settled,
} from "../lib/timelineLabels.js";

/** How long after the last zoom a half-faded label starts to settle. */
const SETTLE_DELAY_MS = 150;
/** How long settling takes. */
const SETTLE_MS = 150;

/**
 * How strongly to draw text that comes and goes with the zoom. It follows the
 * zoom, and never rests half-faded: once the zoom stops, text on its way
 * finishes appearing or disappearing, whichever is nearer. `items` are far
 * enough apart in zoom that only one is ever half-faded.
 */
export function useTextFade(items: readonly { id: string; strength: number }[]): (id: string) => number {
  const settled = useRef<Settled | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const animate = motionAllowed();

  const fading = animate ? items.find((item) => isHalfFaded(item.strength)) : undefined;
  const id = fading?.id;
  const line = fading?.strength;
  if (settled.current && settled.current.id !== id) settled.current = null;

  useEffect(() => {
    if (id === undefined || line === undefined) return;
    let frame = 0;
    const timer = setTimeout(() => {
      const from = settledCurve(line, settled.current);
      const to = from >= READABLE_TEXT / 2 ? READABLE_TEXT : 0;
      if (from === to) return;
      let began: number | null = null;
      const step = (now: number) => {
        began ??= now;
        const t = Math.min(1, (now - began) / SETTLE_MS);
        settled.current = { id, line, text: t === 1 ? to : from + (to - from) * t };
        redraw();
        if (t < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    }, SETTLE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [id, line]);

  return (of) => {
    const strength = items.find((item) => item.id === of)?.strength ?? 0;
    if (!animate) return labelWithoutFade(strength);
    return of === id ? settledCurve(strength, settled.current) : labelCurve(strength);
  };
}

/** How strongly to draw each level's labels. */
export function useLabelStrength(levels: GridLevelLines[]): (level: GridLevelLines) => number {
  const strengthOf = useTextFade(levels.map(({ level: { id }, strength }) => ({ id, strength })));
  return ({ level }) => strengthOf(level.id);
}
