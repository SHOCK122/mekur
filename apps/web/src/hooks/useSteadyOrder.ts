import { useEffect, useMemo, useRef, useState } from "react";
import { inOrderOf, type Arranged, type OpenRow } from "../lib/taskOrder.js";

/** How long after it was last used the list may change its order, when
 * nobody has gone elsewhere. */
export const STILL_MS = 60_000;

/**
 * Keeps the rows in the order they have for as long as someone is using the
 * list, so that nothing moves away under a finger. Once they go elsewhere, or
 * do nothing for a minute, it is in order again.
 */
export function useSteadyOrder(tasks: readonly OpenRow[], goals: readonly OpenRow[]) {
  const [inUse, setInUse] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = useRef<Arranged | null>(null);

  const order = useMemo<Arranged>(() => {
    const next = { tasks: [...tasks], goals: [...goals] };
    return inUse && shown.current ? inOrderOf(shown.current, next) : next;
  }, [tasks, goals, inUse]);
  useEffect(() => {
    shown.current = order;
  }, [order]);
  useEffect(() => () => clearTimeout(timer.current), []);

  function used() {
    setInUse(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setInUse(false), STILL_MS);
  }
  function left() {
    clearTimeout(timer.current);
    setInUse(false);
  }

  return {
    ...order,
    /** For the element around the rows. */
    handlers: {
      onPointerDown: used,
      onPointerMove: used,
      // Scrolling doesn't bubble: the element itself has to scroll.
      onScroll: used,
      onFocus: used,
      onKeyDownCapture: used,
      onPointerLeave: (e: React.PointerEvent<HTMLElement>) => {
        // A finger that is lifted also leaves, but may come back.
        if (e.pointerType === "mouse" && !e.currentTarget.contains(document.activeElement)) left();
      },
      onBlur: (e: React.FocusEvent<HTMLElement>) => {
        // Not when only the window lost focus, or when the row with the
        // focus was taken away.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) left();
      },
    },
  };
}
