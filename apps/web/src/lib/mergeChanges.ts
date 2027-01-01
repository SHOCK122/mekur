import { START_FIELDS, type EventContent, type OccurrenceOverride } from "@schedule-app/shared";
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
import { hasStart } from "./eventContent.js";
import { historyFollowing, startingAgain } from "./occurrenceKeys.js";
import { hasExtraTimes } from "./seriesTimes.js";

type Scheduled = EventContent & { startTime: string };

/** A change that no longer makes sense, because the event was changed on
 * another device meanwhile. Its message is for the person making it. */
export class ChangedElsewhereError extends Error {
  constructor(message = "This event was changed on another device. Look at it again, then repeat your change.") {
    super(message);
    this.name = "ChangedElsewhereError";
  }
}

/** What people call the fields that both devices can have changed. */
const FIELD_NAMES: Partial<Record<keyof EventContent, string>> = {
  title: "title",
  description: "description",
  location: "location",
  startTime: "start",
  endTime: "end",
  deadline: "deadline",
  dueAfter: "deadline",
  tags: "shared tags",
  entries: "entries",
  recurrence: "repeat",
  important: "importance",
  continuous: "“Continuous” setting",
  rank: "place in the order",
  skippedOccurrences: "skipped dates",
  occurrenceOverrides: "moved dates",
};

/** The same field was changed on both devices, to different values. */
function bothChanged(field: keyof EventContent): ChangedElsewhereError {
  const name = FIELD_NAMES[field];
  const what = name ? `the ${name} of this event` : "the same part of this event";
  return new ChangedElsewhereError(
    `Another device changed ${what} too, so your change wasn't saved. Look at it again, or repeat your change to replace the other one.`
  );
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
 * `next`. Throws if that would undo something done to the same item since. */
function mergeList<T>(
  base: T[] = [],
  next: T[] = [],
  latest: T[] = [],
  idOf: (item: T) => number | string,
  field: keyof EventContent
): { merged: T[]; added: T[] } {
  const before = new Map(base.map((item) => [idOf(item), item]));
  const kept = new Set(next.map(idOf));
  const put = next.filter((item) => !same(before.get(idOf(item)), item));
  const replaced = new Set(put.map(idOf));
  const mine = new Map(next.map((item) => [idOf(item), item]));
  const now = new Map(latest.map((item) => [idOf(item), item]));
  for (const id of [...replaced, ...[...before.keys()].filter((id) => !kept.has(id))]) {
    const changedThere = !same(before.get(id), now.get(id));
    if (changedThere && !same(mine.get(id), now.get(id))) throw bothChanged(field);
  }
  return {
    merged: [
      ...latest.filter((item) => !replaced.has(idOf(item)) && (kept.has(idOf(item)) || !before.has(idOf(item)))),
      ...put,
    ],
    added: put.filter((item) => !before.has(idOf(item))),
  };
}

/** Whether the series has an occurrence at this instant. */
function occursAt(event: Scheduled, occurrence: string): boolean {
  return activeOverrides({ ...event, occurrenceOverrides: [{ occurrence, startTime: occurrence }] }).length > 0;
}

/** Whether the end of the repeat in `changes` wasn't chosen, but moved
 * because the series was moved past it on the timeline (see movedSeries), or
 * moved back because that was undone. */
function untilMoved(base: Scheduled, changes: Partial<EventContent>): "along" | "back" | null {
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
function mergedEnd(base: Scheduled, changes: Partial<EventContent>, latest: Scheduled): string | undefined {
  const startMoved = !sameTime(base.startTime, latest.startTime);
  const endMoved = !sameTime(base.endTime, latest.endTime);
  if (changes.startTime === undefined) {
    // Only the end was changed here.
    const movedThere =
      startMoved && sameTime(base.endTime && shifted(base.endTime, base.startTime, latest.startTime), latest.endTime);
    if (movedThere) return changes.endTime && shifted(changes.endTime, base.startTime, latest.startTime);
    if (!endMoved || sameTime(changes.endTime, latest.endTime)) return changes.endTime;
    throw bothChanged("endTime");
  }
  if ("endTime" in changes) {
    // Both were changed here.
    if (!endMoved || sameTime(changes.endTime, latest.endTime)) return changes.endTime;
    // An event moved here keeps the end chosen elsewhere, moved along.
    const movedHere = sameTime(base.endTime && shifted(base.endTime, base.startTime, changes.startTime), changes.endTime);
    if (!movedHere) throw bothChanged("endTime");
    return latest.endTime && shifted(latest.endTime, base.startTime, changes.startTime);
  }
  // This device's start is the only change.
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
function timesChangedApart(base: Scheduled, changes: Partial<EventContent>, latest: Scheduled): boolean {
  if (changes.startTime === undefined && !("recurrence" in changes)) return false;
  const mine = { ...base, ...changes, startTime: changes.startTime ?? base.startTime };
  if (![base, mine, latest].some(hasExtraTimes)) return false;
  const times = (event: Scheduled) => [new Date(event.startTime).getTime(), event.recurrence?.extraTimes ?? []];
  return !same(times(base), times(mine)) || !same(times(base), times(latest));
}

/** One device gave it a repeat, or took that away, and the other a
 * deadline. */
function checkDeadline(result: EventContent) {
  if ((result.deadline && result.recurrence) || (result.dueAfter && !result.recurrence)) throw new ChangedElsewhereError();
}

/**
 * mergeChanges for when the item has no start on one of the two devices, or
 * loses it. Nothing can follow a start then, so a field changed on both is
 * always refused, and so is anything that needs a start that is gone.
 * Removing the start removes what belongs to it, unless another device
 * changed that: the person was asked about what they saw.
 */
function mergeWithoutStart(
  base: EventContent,
  changes: Partial<EventContent>,
  latest: EventContent
): Partial<EventContent> {
  const equal = (field: keyof EventContent, a: EventContent[typeof field], b: EventContent[typeof field]) =>
    field === "startTime" || field === "endTime" ? sameTime(a as string, b as string) : same(a, b);
  const removes = "startTime" in changes && changes.startTime === undefined;
  const merged = { ...changes };
  if (removes) for (const field of START_FIELDS) if (latest[field] !== undefined) merged[field] = undefined;
  for (const field of Object.keys(merged) as (keyof EventContent)[]) {
    if (!equal(field, base[field], latest[field]) && !equal(field, merged[field], latest[field])) throw bothChanged(field);
  }
  const result = { ...latest, ...merged };
  checkDeadline(result);
  if (!hasStart(result)) {
    if (START_FIELDS.some((field) => result[field])) throw new ChangedElsewhereError();
  } else if (
    validateTimes(result.startTime, result.endTime) ||
    validateRepeat(result.startTime, result.recurrence, result.skippedOccurrences)
  ) {
    throw new ChangedElsewhereError();
  }
  return merged;
}

/**
 * `changes` were made to `base`, the event as this device last read it.
 * Returns what to change in `latest`, the event as it is stored now, so
 * that what another device changed since then stays.
 *
 * - A field changed on both devices, to different values, is refused: one
 *   of the two would be lost without anyone being told.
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
 * - Without a start on either device, or when it is removed, see
 *   mergeWithoutStart.
 * - A start and weekdays changed apart may not match: the series then starts
 *   at its first occurrence. Which occurrences it has stays the same.
 *
 * Also throws ChangedElsewhereError when the result makes no sense, such as
 * an end before the start or a repeat with no occurrence left, and when the
 * times of a series with several times of day changed (timesChangedApart).
 */
export function mergeChanges(
  base: EventContent,
  changes: Partial<EventContent>,
  latest: EventContent
): Partial<EventContent> {
  if (!hasStart(base) || !hasStart(latest) || !hasStart({ ...base, ...changes })) {
    return mergeWithoutStart(base, changes, latest);
  }
  const seriesAsKnown = (["startTime", "recurrence", "skippedOccurrences", "occurrenceOverrides"] as const).every(
    (field) => same(base[field], latest[field])
  );
  // First: "the start was changed too" wouldn't say enough about these.
  if (!seriesAsKnown && timesChangedApart(base, changes, latest)) throw new ChangedElsewhereError();
  for (const field of Object.keys(changes) as (keyof EventContent)[]) {
    // These have rules of their own, below and in withHistory.
    if (["endTime", "recurrence", "skippedOccurrences", "occurrenceOverrides", "history"].includes(field)) continue;
    const equal = field === "startTime" ? (a: unknown, b: unknown) => sameTime(a as string, b as string) : same;
    if (!equal(base[field], latest[field]) && !equal(changes[field], latest[field])) throw bothChanged(field);
  }
  const merged = { ...changes };
  const { startTime } = changes;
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
    if (ownRule) {
      const changedThere = !same(base.recurrence, latest.recurrence);
      if (changedThere && !same(changes.recurrence, latest.recurrence)) throw bothChanged("recurrence");
    } else {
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
      const skips = mergeList(base.skippedOccurrences, changes.skippedOccurrences, latest.skippedOccurrences, skipId, "skippedOccurrences");
      merged.skippedOccurrences = skips.merged;
      added.push(...skips.added);
    }
    if ("occurrenceOverrides" in changes) {
      const moves = mergeList(base.occurrenceOverrides, changes.occurrenceOverrides, latest.occurrenceOverrides, overrideId, "occurrenceOverrides");
      merged.occurrenceOverrides = moves.merged;
      added.push(...moves.added.map((move) => move.occurrence));
    }
    // An exception for an occurrence the series no longer has would be
    // saved and do nothing.
    const result = { ...latest, ...merged, startTime: latest.startTime };
    if (!added.every((occurrence) => occursAt(result, occurrence))) throw new ChangedElsewhereError();
  }

  if ("startTime" in changes || "endTime" in changes) {
    const endTime = mergedEnd(base, changes, latest);
    if ("endTime" in changes || !sameTime(endTime, latest.endTime)) merged.endTime = endTime;
  }
  let result = { ...latest, ...merged, startTime: merged.startTime ?? latest.startTime };
  checkDeadline(result);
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

/**
 * `changes`, with the history that goes with them (occurrenceKeys.ts), worked
 * out from what is stored now. Only for a series with several times of day it
 * is taken as given: which of its times moved can't be seen afterwards.
 */
export function withHistory(changes: Partial<EventContent>, latest: EventContent, now: Date): Partial<EventContent> {
  const next = { ...latest, ...changes };
  if (!hasStart(next) || !("startTime" in changes || "recurrence" in changes)) return changes;
  const several = [latest, next].some((event) => hasStart(event) && hasExtraTimes(event));
  if (several && "history" in changes) return changes;
  const { history: _given, ...rest } = changes;
  const history = hasStart(latest) ? historyFollowing(latest, { ...next, history: latest.history }, now) : startingAgain(null, next, now);
  return history === latest.history ? rest : { ...rest, history };
}
