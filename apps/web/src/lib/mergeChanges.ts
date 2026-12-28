import type { EventContent, OccurrenceOverride } from "@schedule-app/shared";
import { validateTimes } from "./datetime.js";
import {
  activeOverrides,
  clockChangeOnly,
  exceptionsFollowingStart,
  followStart,
  movedSeries,
  movedWithStart,
  sameWeekdays,
  startingOnChosenDay,
  startingOnNewDays,
  validateRepeat,
  withClockChange,
} from "./recurrence.js";
import { hasExtraTimes } from "./seriesTimes.js";

/** A change that no longer makes sense, because the event was changed on
 * another device meanwhile. Its message is for the person making it. */
export class ChangedElsewhereError extends Error {
  constructor(message = "This event was changed on another device. Look at it again, then repeat your change.") {
    super(message);
    this.name = "ChangedElsewhereError";
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Exceptions are told apart by the instant of the occurrence they are for. */
const instant = (iso: string): number | string => {
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? iso : ms;
};
const skipId = (skip: string) => instant(skip);
const overrideId = (override: OccurrenceOverride) => instant(override.occurrence);

/** `latest` with what was added, replaced and removed between `base` and
 * `next`. */
function mergeList<T>(
  base: T[] = [],
  next: T[] = [],
  latest: T[] = [],
  idOf: (item: T) => number | string
): { merged: T[]; added: T[] } {
  const before = new Map(base.map((item) => [idOf(item), item]));
  const kept = new Set(next.map(idOf));
  const put = next.filter((item) => !same(before.get(idOf(item)), item));
  const replaced = new Set(put.map(idOf));
  return {
    merged: [
      ...latest.filter((item) => !replaced.has(idOf(item)) && (kept.has(idOf(item)) || !before.has(idOf(item)))),
      ...put,
    ],
    added: put.filter((item) => !before.has(idOf(item))),
  };
}

/** Whether the series has an occurrence at this instant. */
function occursAt(event: EventContent, occurrence: string): boolean {
  return activeOverrides({ ...event, occurrenceOverrides: [{ occurrence, startTime: occurrence }] }).length > 0;
}

/** Whether the end of the repeat in `changes` wasn't chosen, but moved
 * because the series was moved past it on the timeline (see movedSeries), or
 * moved back because that was undone. */
function untilMoved(base: EventContent, changes: Partial<EventContent>): "along" | "back" | null {
  const { recurrence, startTime = base.startTime } = changes;
  const [before, after] = [base.recurrence?.until, recurrence?.until];
  if (!base.recurrence || !recurrence || !before || !after || before === after) return null;
  if (same(movedSeries(base, startTime, { ...recurrence, until: before }).recurrence, recurrence)) return "along";
  const undone = movedSeries({ ...base, ...changes }, base.startTime, { ...base.recurrence, until: after });
  return same(undone.recurrence, base.recurrence) ? "back" : null;
}

/** `iso`, as much later as `to` is than `from`. */
function shifted(iso: string, from: string, to: string): string {
  return new Date(new Date(iso).getTime() + new Date(to).getTime() - new Date(from).getTime()).toISOString();
}
const sameTime = (a?: string, b?: string) =>
  a === undefined || b === undefined ? a === b : new Date(a).getTime() === new Date(b).getTime();

/**
 * The end to save when one device changed the start and the other the end.
 * Each is right on its own, but together they could make an event of an
 * hour run for a day. Moving an event keeps how long it lasts.
 */
function mergedEnd(base: EventContent, changes: Partial<EventContent>, latest: EventContent): string | undefined {
  const startMoved = !sameTime(base.startTime, latest.startTime);
  const endMoved = !sameTime(base.endTime, latest.endTime);
  if (changes.startTime === undefined) {
    // Only the end was changed here.
    if (!startMoved || changes.endTime === undefined) return changes.endTime;
    const movedWhole = sameTime(base.endTime && shifted(base.endTime, base.startTime, latest.startTime), latest.endTime);
    if (movedWhole) return shifted(changes.endTime, base.startTime, latest.startTime);
    if (!endMoved) return changes.endTime;
    throw new ChangedElsewhereError();
  }
  // Both were changed here, or this device's start is the only change.
  if ("endTime" in changes) return changes.endTime;
  if (!endMoved || latest.endTime === undefined) return latest.endTime;
  // Without an end, changing the start moves the event. Its new end, given
  // elsewhere, moves along.
  if (base.endTime === undefined) return shifted(latest.endTime, latest.startTime, changes.startTime);
  // The start was changed on both devices, and the end only there.
  if (startMoved) throw new ChangedElsewhereError();
  return latest.endTime;
}

/** Whether `changes` set the start or the times of day of a series that has
 * several, or another device did. Which time became which can't be told from
 * the two versions, so such changes aren't merged. */
function timesChangedApart(base: EventContent, changes: Partial<EventContent>, latest: EventContent): boolean {
  if (changes.startTime === undefined && !("recurrence" in changes)) return false;
  const mine = { ...base, ...changes };
  if (![base, mine, latest].some(hasExtraTimes)) return false;
  const times = (event: EventContent) => [new Date(event.startTime).getTime(), event.recurrence?.extraTimes ?? []];
  return !same(times(base), times(mine)) || !same(times(base), times(latest));
}

/**
 * `changes` were made to `base`, the event as this device last read it.
 * Returns what to change in `latest`, the event as it is stored now, so
 * that what another device changed since then stays.
 *
 * - A field changed on both devices gets this device's value.
 * - An event moved on one device keeps how long it lasts on the other
 *   (see mergedEnd).
 * - Skipped and moved occurrences are merged one by one.
 * - A moved start takes the repeat pattern and the exceptions with it, and
 *   so does a repeat that gains or loses its time zone, so those are
 *   worked out again from what is stored now.
 * - A repeat that only gained or lost its time zone wasn't chosen here:
 *   the stored one gains or loses it too, and keeps the rest.
 * - Weekdays chosen here without a new start move the start that is stored
 *   now to one of them, and its end along with it.
 * - A start and weekdays changed apart may not match: the series then starts
 *   at its first occurrence. Which occurrences it has stays the same.
 *
 * Throws ChangedElsewhereError when the result makes no sense, such as an
 * end before the start or a repeat with no occurrence left, and when the
 * times of a series with several times of day changed (timesChangedApart).
 */
export function mergeChanges(
  base: EventContent,
  changes: Partial<EventContent>,
  latest: EventContent
): Partial<EventContent> {
  const merged = { ...changes };
  const { startTime } = changes;
  const seriesAsKnown = (["startTime", "recurrence", "skippedOccurrences", "occurrenceOverrides"] as const).every(
    (field) => same(base[field], latest[field])
  );
  if (!seriesAsKnown && timesChangedApart(base, changes, latest)) throw new ChangedElsewhereError();
  // Whether other weekdays were chosen here, and the start wasn't.
  const newDays =
    "recurrence" in changes &&
    startTime === undefined &&
    !sameWeekdays(base.recurrence, changes.recurrence, new Date(base.startTime));

  if (!seriesAsKnown && (startTime !== undefined || "recurrence" in changes)) {
    const from = new Date(latest.startTime);
    const to = new Date(startTime ?? latest.startTime);
    const baseStart = new Date(base.startTime);
    const newStart = new Date(startTime ?? base.startTime);
    // The rule as changed here, apart from an end that only moved.
    const moved = untilMoved(base, changes);
    const carried = moved && changes.recurrence ? { ...changes.recurrence, until: base.recurrence?.until } : changes.recurrence;
    const clock = base.recurrence && carried && clockChangeOnly(base.recurrence, carried, baseStart, newStart);
    // How the repeat followed the start: as in the edit panel, or with its
    // chosen weekdays, as on the timeline.
    const follow = [followStart, movedWithStart].find(
      (by) => base.recurrence && same(carried, by(base.recurrence, baseStart, newStart))
    );
    // The repeat was changed by hand, not only by following the start or
    // changing its clock.
    const ownRule = "recurrence" in changes && !clock && !follow;
    if (!ownRule) {
      delete merged.recurrence;
      if (latest.recurrence) {
        merged.recurrence = clock
          ? withClockChange(latest.recurrence, clock, from, to)
          : (follow ?? followStart)(latest.recurrence, from, to);
      }
    }
    // Along with the start or the repeat, exceptions only change by
    // following them. Those stored now do so instead.
    delete merged.skippedOccurrences;
    delete merged.occurrenceOverrides;
    const start =
      startTime ??
      (newDays ? startingOnNewDays(latest, latest.recurrence, merged.recurrence).startTime : latest.startTime);
    const rule = latest.recurrence && merged.recurrence;
    // The end stored now moves too, if it still has to. Moving back only
    // concerns the end that was moved, not one chosen on the other device.
    const along = !ownRule && moved === "along";
    Object.assign(merged, along ? movedSeries(latest, start, rule) : exceptionsFollowingStart(latest, start, rule));
    if (!ownRule && moved === "back" && rule && rule.until === base.recurrence?.until) {
      merged.recurrence = { ...rule, until: changes.recurrence?.until };
    }
  } else if (!seriesAsKnown) {
    const added: string[] = [];
    if ("skippedOccurrences" in changes) {
      const skips = mergeList(base.skippedOccurrences, changes.skippedOccurrences, latest.skippedOccurrences, skipId);
      merged.skippedOccurrences = skips.merged;
      added.push(...skips.added);
    }
    if ("occurrenceOverrides" in changes) {
      const moves = mergeList(base.occurrenceOverrides, changes.occurrenceOverrides, latest.occurrenceOverrides, overrideId);
      merged.occurrenceOverrides = moves.merged;
      added.push(...moves.added.map((move) => move.occurrence));
    }
    // An exception for an occurrence the series no longer has would be
    // saved and do nothing.
    const result = { ...latest, ...merged };
    if (!added.every((occurrence) => occursAt(result, occurrence))) throw new ChangedElsewhereError();
  }

  if ("startTime" in changes || "endTime" in changes) {
    const endTime = mergedEnd(base, changes, latest);
    if ("endTime" in changes || !sameTime(endTime, latest.endTime)) merged.endTime = endTime;
  }
  let result = { ...latest, ...merged };
  if ("startTime" in changes || "endTime" in changes) {
    if (validateTimes(result.startTime, result.endTime)) throw new ChangedElsewhereError();
  }
  // Each device's change is fine on its own, but not together.
  if (newDays || (!seriesAsKnown && ("startTime" in changes || "recurrence" in changes || "skippedOccurrences" in changes))) {
    let aligned = result;
    if (newDays) aligned = startingOnNewDays(result, latest.recurrence, result.recurrence);
    else if ("startTime" in changes || "recurrence" in changes) {
      aligned = startingOnChosenDay(result, result.recurrence, true);
    }
    if (aligned !== result) {
      result = aligned;
      merged.startTime = aligned.startTime;
      if (aligned.endTime !== undefined) merged.endTime = aligned.endTime;
    }
    if (validateRepeat(result.startTime, result.recurrence, result.skippedOccurrences)) throw new ChangedElsewhereError();
  }
  return merged;
}
