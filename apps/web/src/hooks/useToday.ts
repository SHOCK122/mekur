import { useEffect, useMemo, useState } from "react";
import { localDay, type Day } from "../lib/taskList.js";

/** The local day it is now. Changes only when the day does. */
export function useToday(): Day {
  const [today, setToday] = useState(() => localDay(new Date()));
  useEffect(() => {
    // Looked at every second rather than timed for midnight: a timer runs
    // late after sleep, and the clock or the time zone can be changed.
    const timer = setInterval(() => {
      const next = localDay(new Date());
      setToday((day) =>
        day.start.getTime() === next.start.getTime() && day.end.getTime() === next.end.getTime() ? day : next
      );
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return today;
}

/** The start of the current minute. Only runs while `active`. */
export function useMinute(active: boolean): Date {
  const minute = () => Math.floor(Date.now() / 60_000) * 60_000;
  const [now, setNow] = useState(minute);
  useEffect(() => {
    if (!active) return;
    setNow(minute());
    const timer = setInterval(() => setNow(minute()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return useMemo(() => new Date(now), [now]);
}
