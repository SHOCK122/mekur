import type { DecryptedEvent } from "./events.js";
import { hasStart } from "./eventContent.js";
import { expandOccurrences } from "./recurrence.js";

/** One local day: `start` is in it, `end` is the start of the next one. */
export interface Day {
  start: Date;
  end: Date;
}

/** The local day that `now` is in. Its length follows clock changes. */
export function localDay(now: Date): Day {
  const midnight = (daysLater: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysLater);
  return { start: midnight(0), end: midnight(1) };
}

/** One row of the list. Later issues add kinds: groups, children. */
export type ListRow = TaskRow | GoalRow;

/** Something with no time. */
export interface GoalRow {
  kind: "goal";
  /** The same as for a task that doesn't repeat, so that an item which gets
   * a start, or loses it, is still the same row. */
  key: string;
  eventId: string;
  title: string;
}

export interface TaskRow {
  kind: "task";
  /** Stays the same while the order changes: the event's id and which
   * occurrence of a repeating one it is, wherever that was moved to. */
  key: string;
  eventId: string;
  recurrenceId: Date;
  title: string;
  start: Date;
  end: Date | null;
  continuous: boolean;
}

/** What is on in `day`, in time order. Says nothing about drawing it. */
export function taskRows(events: DecryptedEvent[], day: Day): TaskRow[] {
  const rows: TaskRow[] = [];
  // The range given to expandOccurrences includes its end.
  const lastMoment = new Date(day.end.getTime() - 1);
  for (const event of events) {
    if (!hasStart(event)) continue;
    const add = (recurrenceId: Date, start: Date, end: Date | null) =>
      rows.push({
        kind: "task",
        key: event.recurrence ? `${event.id} ${recurrenceId.getTime()}` : event.id,
        eventId: event.id,
        recurrenceId,
        title: event.title,
        start,
        end,
        continuous: end === null && Boolean(event.continuous),
      });
    for (const { recurrenceId, start, end } of expandOccurrences(event, day.start, lastMoment)) {
      add(recurrenceId, start, end);
    }
    // A continuous item goes on after the day it started. Of one that
    // repeats, only today's starts are listed.
    const start = new Date(event.startTime);
    if (event.continuous && !event.endTime && !event.recurrence && start < day.start) add(start, start, null);
  }
  return rows.sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() ||
      (a.end ?? a.start).getTime() - (b.end ?? b.start).getTime() ||
      (a.key < b.key ? -1 : 1)
  );
}

/** What has no time, in the order it was added. */
export function goalRows(events: DecryptedEvent[]): GoalRow[] {
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return events
    .filter((event) => !hasStart(event))
    .sort((a, b) => order(a.rank ?? "", b.rank ?? "") || order(a.id, b.id))
    .map(({ id, title }) => ({ kind: "goal", key: id, eventId: id, title }));
}

/** Says when a row is scheduled, as seen from `day`. Only what happens in
 * the day has a time: the rest is "until", "from" or "all day". */
export function rowTimes(day: Day, locale?: string): (row: TaskRow) => string {
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
  return ({ start, end, continuous }) => {
    const before = start < day.start;
    if (continuous) return before ? "Ongoing" : `From ${time.format(start)}`;
    if (end === null) return time.format(start);
    const after = end > day.end;
    if (before || start.getTime() === day.start.getTime()) {
      if (end >= day.end) return "All day";
    }
    if (before) return `Until ${time.format(end)}`;
    if (after) return `From ${time.format(start)}`;
    return `${time.format(start)} – ${time.format(end)}`;
  };
}
