import { MAX_EXTRA_TIMES, parseLocalTime, type RecurrenceRule } from "@schedule-app/shared";
import {
  exceptionsFollowingStart,
  extraTimesOf,
  patternZone,
  withExtraTimes,
  type Exceptions,
  type SeriesFields,
} from "./recurrence.js";
import { historyFollowing, startingAgain } from "./occurrenceKeys.js";
import { hasExtraTimes, movingStart, type TimeEdits } from "./seriesTimes.js";
import { wallClockAsUtc } from "./zonedTime.js";

/** One of an item's extra times (RecurrenceRule.extraTimes), as the form
 * shows it. */
export interface TimeDraft {
  /** Tells the fields apart while they are edited. */
  key: number;
  /** As it was stored; absent for one that was added here. Skips and moves
   * belong to one time, so which one became which has to be known. */
  was?: string;
  /** What the field holds: hours and minutes, or nothing yet. */
  text: string;
}

/** The field shows minutes. A dragged time can have seconds too, which stay
 * unless another time is typed. */
const shown = (time: string) => time.slice(0, 5);
const touched = (draft: TimeDraft) => draft.was === undefined || draft.text !== shown(draft.was);

/** A stored item's extra times, in the order of the day. */
export function timeDrafts(event: Partial<SeriesFields>): TimeDraft[] {
  const { startTime, recurrence } = event;
  if (!startTime || !recurrence?.extraTimes) return [];
  const own = wallClockAsUtc(new Date(startTime), patternZone(recurrence)).getTime() % 86_400_000;
  return extraTimesOf(recurrence)
    .filter((time) => parseLocalTime(time) !== own)
    .sort((a, b) => parseLocalTime(a)! - parseLocalTime(b)!)
    .map((was, key) => ({ key, was, text: shown(was) }));
}

/** With a field for another time, or null when there are as many as there
 * can be. */
export function withNewDraft(drafts: TimeDraft[]): TimeDraft[] | null {
  if (drafts.length >= MAX_EXTRA_TIMES) return null;
  return [...drafts, { key: Math.max(-1, ...drafts.map((draft) => draft.key)) + 1, text: "" }];
}

/** The start's time of day on the clock that the extra times are on. */
export function startClock(rule: RecurrenceRule, start: Date): string {
  return wallClockAsUtc(start, patternZone(rule)).toISOString().slice(11, 16);
}

/** What the drafts typed here repeat: the start's own time, or another one
 * of the list. Each is saved once. */
export function repeatedTimes(drafts: TimeDraft[], start: string | null): { key: number; time: string; isStart: boolean }[] {
  return drafts.flatMap((draft) => {
    if (!draft.text || !touched(draft)) return [];
    const isStart = draft.text === start;
    // Of two that were both typed, the later one in the list.
    const other = drafts.some((one) => one.text === draft.text && one.key !== draft.key && (!touched(one) || one.key < draft.key));
    return isStart || other ? [{ key: draft.key, time: draft.text, isStart }] : [];
  });
}

/** Whether a newly typed start is one of the times that were there already. */
export function startMeetsTime(drafts: TimeDraft[], start: string | null): boolean {
  return drafts.some((draft) => !touched(draft) && draft.text === start);
}

function editsOf(before: TimeDraft[], drafts: TimeDraft[]): TimeEdits | null {
  const changed = new Map<string, string | null>();
  for (const { was } of before) {
    const now = drafts.find((draft) => draft.was === was);
    if (!now) changed.set(was!, null);
    else if (touched(now)) changed.set(was!, now.text);
  }
  const added = drafts.flatMap((draft) => (draft.was === undefined && draft.text ? [draft.text] : []));
  return changed.size > 0 || added.length > 0 ? { changed, added } : null;
}

/** `rule` with the times typed for a new series starting at `start`: each
 * once, and not the start's own. */
export function withDrafts(rule: RecurrenceRule, start: Date, drafts: TimeDraft[]): RecurrenceRule {
  const own = startClock(rule, start);
  const times = [...new Set(drafts.map((draft) => draft.text))].filter((time) => time && time !== own).sort();
  return withExtraTimes(rule, start, times) ?? withExtraTimes(rule, start, [])!;
}

type NewSeries = Pick<SeriesFields, "startTime" | "endTime" | "recurrence" | "history"> & Exceptions;

/**
 * The series when its extra times were edited, or a new start was typed for
 * one that has them: that moves only the start's time, or all of them to
 * another day, and another time may have to become the start. `recurrence`
 * is the rule as edited along with it. Null when neither is so, and it can
 * be saved like any other repeat.
 */
export function editedTimes(
  event: SeriesFields,
  times: { startTime: string; endTime?: string },
  recurrence: RecurrenceRule,
  drafts: TimeDraft[],
  startTyped: boolean
): NewSeries | null {
  const edits = editsOf(timeDrafts(event), drafts);
  // By the hour or minute there are none, and they are gone from the rule.
  if (!withExtraTimes(recurrence, new Date(times.startTime), ["00:00"])) return null;
  if (hasExtraTimes(event)) return edits || startTyped ? movingStart(event, times, recurrence, edits ?? undefined) : null;
  if (!edits) return null;

  const from = new Date(event.startTime);
  // Its first ones. An older rule gains its time zone with them, and its
  // skips and moves come along: before they follow a new start.
  let before = event;
  const gained = event.recurrence && withExtraTimes(event.recurrence, from, edits.added);
  if (gained) {
    before = { ...event, ...exceptionsFollowingStart(event, event.startTime, gained), recurrence: withExtraTimes(gained, from, [])! };
  }
  const start = new Date(times.startTime);
  const next = withDrafts(recurrence, start, drafts);
  const withoutThem = withExtraTimes(next, start, [])!;
  const exceptions = { ...before, ...exceptionsFollowingStart(before, times.startTime, withoutThem) };
  // What was checked off follows the start and the time zone first, too.
  // Another number of times a day then starts a new history, if another
  // repeat didn't already.
  let history: SeriesFields["history"];
  if (event.recurrence) {
    const now = new Date();
    const moved = { ...event, ...times, recurrence: withoutThem };
    moved.history = historyFollowing(event, moved, now);
    const goesOn = (moved.history?.at(-1)?.id ?? 0) === (event.history?.at(-1)?.id ?? 0);
    history = goesOn ? startingAgain(moved, { ...moved, recurrence: next }, now) : moved.history;
  }
  return {
    ...times,
    recurrence: next,
    ...(history && { history }),
    ...(exceptions.skippedOccurrences !== event.skippedOccurrences && { skippedOccurrences: exceptions.skippedOccurrences }),
    ...(exceptions.occurrenceOverrides !== event.occurrenceOverrides && { occurrenceOverrides: exceptions.occurrenceOverrides }),
  };
}
