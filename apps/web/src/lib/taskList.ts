import { mayCheckOff } from "./checkoffs.js";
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

/** One row of the list. */
export type ListRow = TaskRow | GoalRow | DoneRow;

interface RowBase {
  key: string;
  eventId: string;
  title: string;
  deadline?: string;
  /** Ids of its tags. */
  tags?: string[];
  /** Whether this person can check it off. Null when that can't be done to
   * the row as a whole. */
  mayCheck: boolean | null;
  /** The item it is under (nesting.ts). `direct` if its row is inside that
   * one's. */
  under?: { title: string; direct: boolean };
  /** The rows of what is under it. */
  children?: ListRow[];
}

/** Something with no start; it may have a deadline. Its key is the same as for a task that doesn't
 * repeat, so that an item which gets a start, or loses it, is still the same
 * row. */
export interface GoalRow extends RowBase {
  kind: "goal";
}

/** Something checked off, whenever it was. Another row than it had before:
 * the place where that was belongs to the next one. */
export interface DoneRow extends RowBase {
  kind: "done";
  /** Null for a goal. */
  start: Date | null;
}

export interface TaskRow extends RowBase {
  kind: "task";
  /** Stays the same while the order changes: the event's id and which
   * occurrence of a repeating one it is, wherever that was moved to. */
  key: string;
  recurrenceId: Date;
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
        deadline: event.deadline,
        tags: event.privateDetails?.tags,
        mayCheck: mayCheckOff(event),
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

/** What has no start, in the order it was added. */
export function goalRows(events: DecryptedEvent[]): GoalRow[] {
  return events
    .filter((event) => !hasStart(event))
    .sort(byAge)
    .map((event) => ({ kind: "goal", key: event.id, ...rowBase(event) }));
}

/** What is done, the latest first. Goals come first: they have no day. */
export function doneRows(events: DecryptedEvent[]): DoneRow[] {
  return [...events]
    .sort((a, b) => {
      const [first, second] = [b, a].map((e) => (hasStart(e) ? new Date(e.startTime).getTime() : Number.MAX_VALUE));
      return first! - second! || byAge(b, a);
    })
    .map((event) => ({
      kind: "done",
      key: `done ${event.id}`,
      ...rowBase(event),
      start: hasStart(event) ? new Date(event.startTime) : null,
    }));
}

const rowBase = (event: DecryptedEvent) => ({
  eventId: event.id,
  title: event.title,
  deadline: event.deadline,
  tags: event.privateDetails?.tags,
  mayCheck: mayCheckOff(event),
});

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byAge = (a: DecryptedEvent, b: DecryptedEvent) => order(a.rank ?? "", b.rank ?? "") || order(a.id, b.id);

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
