import type { DoneLookup } from "./checkoffs.js";
import { deadlineOf, howNear, isSoon, type Near } from "./deadline.js";
import type { DecryptedEvent, ScheduledEvent } from "./events.js";
import { hasStart } from "./eventContent.js";
import { MAX_MISSED, missedBefore, type Missed } from "./missed.js";
import { countedApart } from "./occurrenceKeys.js";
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
  /** How near that is. Absent for what is done, and for what repeats. */
  near?: Near;
  important?: boolean;
  /** What it is under is done, and it is the first of what is left there. */
  next?: boolean;
  /** Whether this person can check it off. */
  mayCheck: boolean;
  /** The item it is under (nesting.ts). `direct` if its row is inside that
   * one's. */
  under?: { title: string; direct: boolean };
  /** The rows of what is under it. */
  children?: ListRow[];
}

/** The rows with what is under them, in the order of the page. */
export const rowsIn = (rows: ListRow[]): ListRow[] => rows.flatMap((row) => [row, ...rowsIn(row.children ?? [])]);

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
  /** For one occurrence of a repeating item. */
  recurrenceId?: Date;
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
  /** From an earlier day, and not done since. Or of another day, and here
   * because it is due. */
  carried?: boolean;
  /** How many weren't done, this one included. Absent for one. More than
   * MAX_MISSED means at least that many. */
  count?: number;
  /** Of one of several times a day, the other times that weren't done: one
   * check clears them too. */
  also?: Date[];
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
        key: taskKey(event, recurrenceId),
        ...rowBase(event, start),
        recurrenceId,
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
  return rows.sort(inTimeOrder);
}

const inTimeOrder = (a: TaskRow, b: TaskRow) =>
  a.start.getTime() - b.start.getTime() ||
  (a.end ?? a.start).getTime() - (b.end ?? b.start).getTime() ||
  (a.key < b.key ? -1 : 1);

/** The key of an item's row, or of one of its occurrences. */
export const taskKey = (event: Pick<DecryptedEvent, "id" | "recurrence">, recurrenceId?: Date) =>
  event.recurrence && recurrenceId ? `${event.id} ${recurrenceId.getTime()}` : event.id;

export interface TodaysList {
  tasks: TaskRow[];
  goals: GoalRow[];
  done: DoneRow[];
  /** Whether something that is on today is done. */
  doneToday: boolean;
  /** Events from earlier days, with a start and an end, of which it isn't
   * known whether they happened. The latest first. They aren't in `tasks`. */
  past: TaskRow[];
}

/**
 * The list for `day`: what is on, what wasn't done on earlier days, the goals
 * and what is done. In order of time; taskOrder.ts puts the most urgent first.
 *
 * What repeats is never there twice for having been missed: today's copy says
 * how often. If there is none today, the last one stays. What started before
 * `carryFrom` isn't carried along, and nothing is while that isn't known.
 * Nor are tasks that this person can't check off. Past events are: those can
 * be dismissed.
 */
export function todaysList(
  events: DecryptedEvent[],
  day: Day,
  now: Date,
  carryFrom: Date | null,
  isDone: DoneLookup,
  isSettled: DoneLookup = isDone
): TodaysList {
  const onToday = new Map<string, TaskRow[]>();
  for (const row of taskRows(events, day)) onToday.set(row.eventId, [...(onToday.get(row.eventId) ?? []), row]);
  const tasks: TaskRow[] = [];
  const doneOccurrences: TaskRow[] = [];
  let doneToday = false;
  const past: TaskRow[] = [];
  const nearOf = ({ deadline }: { deadline?: string }) =>
    deadline === undefined ? undefined : howNear(deadline, day.start, now);

  const carry = (event: ScheduledEvent, recurrenceId: Date, start: Date, count: number, to = event.endTime ? past : tasks, first = start) =>
    to.push({
      kind: "task",
      key: taskKey(event, recurrenceId),
      ...rowBase(event, first),
      recurrenceId,
      start,
      end: null,
      continuous: false,
      carried: true,
      ...(count > 1 && { count }),
    });

  for (const event of events) {
    if (!hasStart(event)) continue;
    const rows = onToday.get(event.id) ?? [];
    const done = rows.filter((row) => isDone(event, row.recurrenceId));
    doneToday ||= done.length > 0;
    let open = rows.filter((row) => !done.includes(row));
    const parts = event.recurrence && countedApart(event);
    if (parts) doneOccurrences.push(...done);
    if (event.canEdit && parts && parts.withinDay) {
      open = upToNow(open, done, now);
    } else if ((event.canEdit || event.endTime) && parts && carryFrom) {
      const left: Missed[] = [];
      for (const [time, { latest, first, count }] of missedBefore(event, day.start, carryFrom, isSettled)) {
        const sameTime = (row: TaskRow) => parts.timeOf(row.recurrenceId) === time;
        // One check clears them all.
        if (done.some(sameTime)) continue;
        const copy = open.find(sameTime);
        if (copy) open = open.map((row) => (row === copy && event.canEdit ? { ...row, count: count + 1, deadline: deadlineOf(event, first.start) } : row));
        else if (!event.endTime || (event.canEdit && isSoon(nearOf({ deadline: deadlineOf(event, first.start) })))) carry(event, latest.recurrenceId, latest.start, count, tasks, first.start);
        else left.push({ latest, first, count });
      }
      // An event that has several times is one event.
      if (left.length > 0) {
        const [last, ...others] = left.sort((a, b) => b.latest.start.getTime() - a.latest.start.getTime());
        carry(event, last!.latest.recurrenceId, last!.latest.start, left.reduce((sum, { count }) => sum + count, 0), past);
        if (others.length > 0) past.at(-1)!.also = others.map(({ latest }) => latest.recurrenceId);
      }
    } else if ((event.canEdit || event.endTime) && !event.recurrence && rows.length === 0 && !isSettled(event)) {
      const start = new Date(event.startTime);
      // What is due soon is listed whatever day it is on.
      if (event.canEdit && isSoon(nearOf(event))) carry(event, start, start, 1, tasks);
      else if (carryFrom && start >= carryFrom && start < day.start) carry(event, start, start, 1);
    }
    tasks.push(...open);
  }
  const withNear = <T extends ListRow>(row: T): T => {
    const near = nearOf(row);
    return near ? { ...row, near } : row;
  };

  return {
    tasks: tasks.sort(inTimeOrder).map(withNear),
    goals: goalRows(events.filter((e) => !isDone(e))).map(withNear),
    // Of what repeats, only today's: the rest is on the timeline.
    done: doneRows(
      events.filter((e) => isDone(e)),
      doneOccurrences
    ),
    doneToday,
    past: past.sort((a, b) => inTimeOrder(b, a)).map(withNear),
  };
}

/** Of what repeats by the hour or minute, those up to now are one row too,
 * counted since the last that was done today. */
function upToNow(open: TaskRow[], done: TaskRow[], now: Date): TaskRow[] {
  const lastDone = Math.max(0, ...done.map((row) => row.start.getTime()));
  const past = open.filter((row) => row.start <= now && row.start.getTime() > lastDone);
  const later = open.filter((row) => row.start > now);
  const latest = past.at(-1);
  return latest ? [{ ...latest, ...(past.length > 1 && { count: past.length }), deadline: past[0]!.deadline }, ...later] : later;
}

/** A count in words, for screen readers, and as it is drawn. */
export function countText(count: number): { short: string; words: string } {
  const most = count > MAX_MISSED;
  return { short: `×${most ? `${MAX_MISSED}+` : count}`, words: `${most ? `more than ${MAX_MISSED}` : count} not done` };
}

/** A count of what was missed stands out in steps, up to a limit. The same
 * ones put it higher in the list. */
export const countLevel = (count = 1): 0 | 1 | 2 | 3 => (count < 2 ? 0 : count < 3 ? 1 : count < 5 ? 2 : 3);

/** What has no start, in the order it was added. */
export function goalRows(events: DecryptedEvent[]): GoalRow[] {
  return events
    .filter((event) => !hasStart(event))
    .sort(byAge)
    .map((event) => ({ kind: "goal", key: event.id, ...rowBase(event) }));
}

/** The key of a row once it is done. */
export const doneKey = (key: string) => `done ${key}`;

/** What is done, the latest first. Goals come first: they have no day.
 * `occurrences` are those of repeating items. */
export function doneRows(events: DecryptedEvent[], occurrences: TaskRow[] = []): DoneRow[] {
  const whole = [...events]
    .sort((a, b) => byAge(b, a))
    .map((event): DoneRow => ({
      kind: "done",
      key: doneKey(event.id),
      ...rowBase(event),
      start: hasStart(event) ? new Date(event.startTime) : null,
    }));
  const single = occurrences.map(({ key, eventId, title, mayCheck, start, recurrenceId }): DoneRow => ({
    kind: "done",
    key: doneKey(key),
    eventId,
    title,
    mayCheck,
    start,
    recurrenceId,
  }));
  const time = (row: DoneRow) => row.start?.getTime() ?? Number.MAX_VALUE;
  return [...whole, ...single].sort((a, b) => time(b) - time(a));
}

/** `start` is that of the occurrence whose deadline it has. */
const rowBase = (event: DecryptedEvent, start?: Date) => ({
  eventId: event.id,
  title: event.title,
  deadline: deadlineOf(event, start),
  important: Boolean(event.important),
  mayCheck: event.canEdit,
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
