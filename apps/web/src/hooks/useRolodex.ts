import { useCallback, useEffect, useRef, useState } from "react";
import { motionAllowed } from "../lib/motion.js";
import { indexAt, spotAt, timeAt, type RolodexEntry, type Spot } from "../lib/rolodex.js";

/** How long one step takes. */
const GLIDE_MS = 160;
/** How long after the last movement the names may turn back into a plain
 * list, if they fit by then. */
const REST_MS = 1000;

/**
 * Moves the view from one start to another. The only position in time is
 * `centre`, which this sets; what it keeps is which entry that stands for.
 */
export function useRolodex(entries: readonly RolodexEntry[], centre: number, setCentre: (centre: number) => void) {
  const [spot, setSpot] = useState<Spot | null>(null);
  const index = entries.length > 0 ? indexAt(entries, centre, spot) : 0;
  /** As drawn last, for what happens between two renders. */
  const latest = useRef({ entries, index });
  latest.current = { entries, index };
  /** Where a glide is going. */
  const target = useRef<string | null>(null);
  const frame = useRef<number | null>(null);

  const [resting, setResting] = useState(true);
  const restTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** Whether it was under way. */
  const stop = useCallback((): boolean => {
    const gliding = frame.current !== null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    target.current = null;
    return gliding;
  }, []);

  const show = useCallback(
    (at: number) => {
      const { entries } = latest.current;
      latest.current = { entries, index: at };
      setSpot(spotAt(entries, at));
      setCentre(timeAt(entries, at));
      setResting(false);
      clearTimeout(restTimer.current);
      restTimer.current = setTimeout(() => setResting(true), REST_MS);
    },
    [setCentre]
  );

  /** To an entry, gliding if that is allowed. */
  const goTo = useCallback(
    (key: string) => {
      stop();
      const to = latest.current.entries.findIndex((entry) => entry.key === key);
      if (to < 0) return;
      if (to === latest.current.index) return;
      if (!motionAllowed()) {
        show(to);
        return;
      }
      target.current = key;
      const distance = to - latest.current.index;
      let began: number | null = null;
      const step = (now: number) => {
        began ??= now;
        const t = Math.min(1, (now - began) / GLIDE_MS);
        // Others come into view on the way, so it is counted from the end.
        const goal = latest.current.entries.findIndex((entry) => entry.key === key);
        if (goal < 0) {
          stop();
          return;
        }
        const last = latest.current.entries.length - 1;
        show(Math.max(0, Math.min(last, goal - distance * (1 - t) ** 3)));
        if (t === 1) stop();
        else frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [show, stop]
  );

  /** Later or earlier by one, counted from where it is already going. */
  const stepBy = useCallback(
    (by: number) => {
      const { entries, index } = latest.current;
      if (entries.length === 0) return;
      const going = entries.findIndex((entry) => entry.key === target.current);
      // From between two, the first step is to the next in that direction.
      const from = going >= 0 ? going : by > 0 ? Math.floor(index + 1e-6) : Math.ceil(index - 1e-6);
      goTo(entries[Math.max(0, Math.min(entries.length - 1, from + by))]!.key);
    },
    [goTo]
  );

  /** Along with a finger, by part of an entry. */
  const moveBy = useCallback(
    (by: number) => {
      stop();
      const { entries, index } = latest.current;
      if (entries.length > 0) show(Math.max(0, Math.min(entries.length - 1, index + by)));
    },
    [show, stop]
  );

  /** Stays with an entry whose start is about to become this. */
  const follow = useCallback(
    (key: string, startMs: number) => {
      stop();
      setSpot({ key, fraction: 0 });
      setCentre(startMs);
    },
    [setCentre, stop]
  );

  const settle = useCallback(() => {
    const { entries, index } = latest.current;
    const nearest = entries[Math.round(index)];
    if (nearest) goTo(nearest.key);
  }, [goTo]);

  useEffect(
    () => () => {
      stop();
      clearTimeout(restTimer.current);
    },
    [stop]
  );

  return { index, current: entries[Math.round(index)]?.key ?? null, resting, stop, goTo, stepBy, moveBy, settle, follow };
}
