import type { DoneLookup } from "./checkoffs.js";
import type { ScheduledEvent } from "./events.js";
import { countedApart } from "./occurrenceKeys.js";
import { expandOccurrences, type Occurrence } from "./recurrence.js";

/** What wasn't done of a series, or of one of its times of day. */
export interface Missed {
  latest: Occurrence;
  /** The one from longest ago, which is due first. */
  first: Occurrence;
  /** More than MAX_MISSED means at least that many. */
  count: number;
}

export const MAX_MISSED = 99;

const DAY = 86_400_000;
/** How far to look back at once: far enough to be quick, and with fewer
 * occurrences than expandOccurrences returns, at 12 times a day too. */
const STEP_DAYS = { DAILY: 30, WEEKLY: 210, MONTHLY: 900, YEARLY: 10_000, HOURLY: 1, MINUTELY: 1 };

/** Working out when a series happens takes far longer than looking up what is
 * done, and doesn't change when something is checked off. Events are replaced
 * when they change, so what is kept for one stays right. */
const expanded = new WeakMap<ScheduledEvent, Map<string, Occurrence[]>>();
/** A day has at most a few windows. Older days' are let go. */
const MAX_KEPT = 50;

function latestFirst(event: ScheduledEvent, start: number, end: number): Occurrence[] {
  const kept = expanded.get(event) ?? new Map<string, Occurrence[]>();
  expanded.set(event, kept);
  const key = `${start} ${end}`;
  let found = kept.get(key);
  if (!found) {
    if (kept.size >= MAX_KEPT) kept.clear();
    found = expandOccurrences(event, new Date(start), new Date(end - 1)).reverse();
    kept.set(key, found);
  }
  return found;
}

/**
 * What wasn't done before `before`, back to the last time that it was, or was
 * dismissed: either clears all that came before it. Each time of day counts by itself.
 *
 * Nothing before `from` counts, nor before the repeat was last changed. An
 * occurrence that was moved counts where it is now. It stops looking once
 * everything is known, so it doesn't matter when the series began.
 */
export function missedBefore(event: ScheduledEvent, before: Date, from: Date, isSettled: DoneLookup): Map<string, Missed> {
  const missed = new Map<string, Missed>();
  const parts = countedApart(event);
  if (!event.recurrence || !parts || parts.withinDay) return missed;
  const known = new Set<string>();
  const { since } = parts;
  const first = Math.max(from.getTime(), since?.getTime() ?? 0, new Date(event.startTime).getTime() - DAY);
  const step = STEP_DAYS[event.recurrence.freq] * DAY;
  // Most things were done within the last week.
  let size = Math.min(step, 7 * DAY);
  for (let end = before.getTime(); end > first && known.size < parts.times; end -= size, size = step) {
    const start = Math.max(first, end - size);
    for (const occurrence of latestFirst(event, start, end)) {
      const { recurrenceId } = occurrence;
      if (occurrence.start.getTime() < start || (since && recurrenceId < since)) continue;
      // Still going on.
      if (occurrence.end && occurrence.end > before) continue;
      const time = parts.timeOf(recurrenceId);
      if (known.has(time)) continue;
      const so = missed.get(time);
      if (isSettled(event, recurrenceId) || (so?.count ?? 0) > MAX_MISSED) known.add(time);
      else missed.set(time, { latest: so?.latest ?? occurrence, first: occurrence, count: (so?.count ?? 0) + 1 });
    }
  }
  return missed;
}
