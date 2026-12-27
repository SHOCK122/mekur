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
 * How strongly to draw each level's labels. They follow the zoom, and never
 * rest half-faded: once the zoom stops, a label on its way finishes
 * appearing or disappearing, whichever is nearer.
 */
export function useLabelStrength(levels: GridLevelLines[]): (level: GridLevelLines) => number {
  const settled = useRef<Settled | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const animate = motionAllowed();

  // Levels are far enough apart in scale that only one is ever half-faded.
  const fading = animate ? levels.find((l) => isHalfFaded(l.strength)) : undefined;
  const level = fading?.level.id;
  const line = fading?.strength;
  if (settled.current && settled.current.level !== level) settled.current = null;

  useEffect(() => {
    if (level === undefined || line === undefined) return;
    let frame = 0;
    const timer = setTimeout(() => {
      const from = settledCurve(line, settled.current);
      const to = from >= READABLE_TEXT / 2 ? READABLE_TEXT : 0;
      if (from === to) return;
      let began: number | null = null;
      const step = (now: number) => {
        began ??= now;
        const t = Math.min(1, (now - began) / SETTLE_MS);
        settled.current = { level, line, text: t === 1 ? to : from + (to - from) * t };
        redraw();
        if (t < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    }, SETTLE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [level, line]);

  return ({ level: { id }, strength }) => {
    if (!animate) return labelWithoutFade(strength);
    return id === level ? settledCurve(strength, settled.current) : labelCurve(strength);
  };
}
