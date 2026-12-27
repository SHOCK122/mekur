import { useCallback, useEffect, useRef, useState } from "react";
import { zoomSpan } from "../lib/timeline.js";

/** How long a button press takes to zoom. */
const ZOOM_MS = 200;

/** Whether to animate. Without a way to ask, don't. */
function motionAllowed(): boolean {
  return typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * The timeline's span. `spanSeconds` is what is drawn; `targetSeconds` is
 * where it is heading, which is the same except during a button's short
 * animation.
 */
export function useZoom(initialSeconds: number) {
  const [spanSeconds, setSpanSeconds] = useState(initialSeconds);
  const [targetSeconds, setTargetSeconds] = useState(initialSeconds);
  const span = useRef(initialSeconds);
  const target = useRef(initialSeconds);
  const frame = useRef<number | null>(null);

  const stop = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  const show = useCallback((seconds: number) => {
    span.current = seconds;
    setSpanSeconds(seconds);
  }, []);

  const aim = useCallback((seconds: number) => {
    target.current = seconds;
    setTargetSeconds(seconds);
  }, []);

  /** Zooms at once, from what is drawn now: for the wheel, whose steps
   * are already small. */
  const zoomBy = useCallback(
    (factor: number) => {
      stop();
      aim(zoomSpan(span.current, factor));
      show(target.current);
    },
    [stop, aim, show]
  );

  /** Zooms smoothly: for a button. Pressing again before it has arrived
   * goes further from where it was heading. */
  const zoomSmoothlyBy = useCallback(
    (factor: number) => {
      stop();
      aim(zoomSpan(target.current, factor));
      if (!motionAllowed()) {
        show(target.current);
        return;
      }
      const from = span.current;
      const ratio = target.current / from;
      let began: number | null = null;
      const step = (now: number) => {
        began ??= now;
        const t = Math.min(1, (now - began) / ZOOM_MS);
        // Even in proportion, like the wheel, and slowing down at the end.
        const eased = 1 - (1 - t) ** 3;
        show(t === 1 ? target.current : from * ratio ** eased);
        frame.current = t === 1 ? null : requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [stop, aim, show]
  );

  useEffect(() => stop, [stop]);

  return { spanSeconds, targetSeconds, zoomBy, zoomSmoothlyBy };
}
