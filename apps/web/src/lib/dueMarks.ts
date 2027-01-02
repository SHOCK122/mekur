import type { DoneLookup } from "./checkoffs.js";
import { deadlineOf, dueAt, type TimelineItem } from "./deadline.js";
import { expandOccurrences, type Occurrence } from "./recurrence.js";

/**
 * Where the timeline shows that something with a start is due. Something with
 * only a deadline is drawn at it instead, and has no mark.
 */
export interface DueMark {
  occurrence: Occurrence;
  due: Date;
}

const DAY_MS = 86_400_000;
/** What was worked out, as Temporal is slow and the timeline asks on every
 * frame. Kept for as long as the deadline stays as it is. */
const known = new WeakMap<object, Map<string, number>>();
const MAX_KNOWN = 2_000;

function dueOf(event: TimelineItem, start: Date): Date | null {
  const rule = event.recurrence && event.dueAfter;
  if (!rule) return event.deadline === undefined || event.recurrence ? null : dueAt(event.deadline);
  const kept = known.get(rule) ?? new Map<string, number>();
  known.set(rule, kept);
  const key = `${start.getTime()} ${event.recurrence!.tzid}`;
  let due = kept.get(key);
  if (due === undefined) {
    if (kept.size >= MAX_KNOWN) kept.clear();
    kept.set(key, (due = dueAt(deadlineOf(event, start)!).getTime()));
  }
  return new Date(due);
}

/** Whether an occurrence was over when the view begins. One that ends just
 * then isn't in view either (expandOccurrences). */
export const isOverBefore = ({ start, end }: Occurrence, viewStart: Date): boolean =>
  end ? end <= viewStart : start < viewStart;

/** Those that started before the view and are due in it. */
function dueFromBefore(event: TimelineItem, viewStart: Date, viewEnd: Date): Occurrence[] {
  const isBefore = (occurrence: Occurrence) => isOverBefore(occurrence, viewStart);
  if (!event.recurrence) {
    const start = new Date(event.startTime);
    const end = event.endTime ? new Date(event.endTime) : null;
    return [{ start, end, skipped: false, recurrenceId: start, moved: false }].filter(isBefore);
  }
  const after = event.dueAfter!;
  // Only as far back as a deadline in view can be from its start, give or take
  // the time of day and a change of the clocks. So it looks through as much
  // time as is in view, however long the deadline is.
  const [least, most] =
    "minutes" in after ? [after.minutes * 60_000, after.minutes * 60_000] : [(after.days - 1) * DAY_MS, (after.days + 2) * DAY_MS];
  const from = new Date(viewStart.getTime() - most);
  const to = new Date(Math.min(viewStart.getTime() - 1, viewEnd.getTime() - least));
  return to < from ? [] : expandOccurrences(event, from, to).filter(isBefore);
}

/** The marks for `occurrences`, those in view, and for earlier ones that are
 * due in it. What is done or dismissed is no longer due. With less than `minGapMs` from one
 * to the next there are none: they would only be a smear. */
export function dueMarks(
  event: TimelineItem,
  occurrences: Occurrence[],
  viewStart: Date,
  viewEnd: Date,
  minGapMs: number,
  isSettled: DoneLookup
): DueMark[] {
  if (event.due || (event.recurrence ? !event.dueAfter : event.deadline === undefined)) return [];
  const isDense = (list: Occurrence[]) =>
    list.some((o, i) => i > 0 && o.start.getTime() - list[i - 1]!.start.getTime() < minGapMs);
  if (isDense(occurrences)) return [];
  const before = dueFromBefore(event, viewStart, viewEnd);
  if (isDense(before)) return [];
  const marks: DueMark[] = [];
  for (const occurrence of [...before, ...occurrences.filter((o) => !before.some((b) => b.recurrenceId.getTime() === o.recurrenceId.getTime()))]) {
    if (isSettled(event, occurrence.recurrenceId)) continue;
    const due = dueOf(event, occurrence.start);
    if (due && due >= viewStart && (due <= viewEnd || !before.includes(occurrence))) marks.push({ occurrence, due });
  }
  return marks;
}
