import type { OccurrenceOverride, RecurrenceRule } from "@schedule-app/shared";
import { localTime, movedHistory, startingAgain, timeOf, type Place } from "./occurrenceKeys.js";
import {
  DAY_MS,
  atInstant,
  carriedMove,
  followsStart,
  movedWithStart,
  placement,
  sameRule,
  seriesOccursAt,
  seriesRules,
  startOfDay,
  untilFirst,
  type Exceptions,
  type SeriesFields,
  type SeriesRule,
} from "./recurrence.js";

/**
 * Moving a series that repeats at several times of day
 * (RecurrenceRule.extraTimes).
 *
 * One of the times is the series' start; the others are kept in the rule,
 * and begin on the start's day if they are later than it, or else on the
 * next. Moving a time can change which one has to be the start, so a move is
 * worked out for every time on its own: which day it began on, and where its
 * skips and moves belong. The new start is then the earliest beginning. An
 * occurrence that this would add before a time's own beginning is skipped.
 */

/** Whether the series repeats at more than its start's time of day. */
export function hasExtraTimes(event: SeriesFields): boolean {
  return timesPerDay(event) > 1;
}

/** At how many times of day the series repeats; 1 without a repeat. */
export function timesPerDay(event: SeriesFields): number {
  // Asked on every render, for events that mostly have no extra times.
  if (!event.recurrence?.extraTimes) return 1;
  return seriesRules(event.recurrence, new Date(event.startTime))?.length ?? 1;
}

/** Where a series and its occurrences go. */
export interface MovedSeries {
  /** What changes. An `endTime` that is there but undefined is no end. */
  fields: Pick<SeriesFields, "startTime" | "endTime" | "recurrence" | "history"> & Exceptions;
  /** The occurrence that was moved, by the start the series now gives it. */
  landed: Date;
}

interface Times {
  startTime: string;
  endTime?: string;
}

/**
 * The series when its occurrence at `grabbed` is moved to `times` on the
 * timeline, and the rest follows:
 * - Another time of day changes only the time that was moved.
 * - Another day moves all the times. Except in an "every day" repeat, moved
 *   past midnight by less than 24 hours: every day has the time either way,
 *   so the others stay.
 *
 * Null when the series has no occurrence at `grabbed`.
 */
export function movingOccurrence(event: SeriesFields, grabbed: Date, times: Times): MovedSeries | null {
  const rule = event.recurrence;
  const series = rule && seriesRules(rule, new Date(event.startTime));
  const moved = series && atInstant(series, grabbed)[0];
  if (!series || !moved) return null;
  const { recurrence, toRule } = moved;
  const to = toRule(new Date(times.startTime)).getTime();
  const from = startOfDay(toRule(grabbed).getTime()) + timeOf(moved);
  const days = (startOfDay(to) - startOfDay(from)) / DAY_MS;
  const everyDay = recurrence.freq === "DAILY" && recurrence.interval === 1 && !recurrence.byDay;
  return moveTime(event, series, {
    moved,
    time: to - startOfDay(to),
    days,
    alone: everyDay && days !== 0 && Math.abs(to - from) < DAY_MS,
    times,
    ruleFrom: (start) => movedWithStart(rule, new Date(event.startTime), start),
    grabbedDay: startOfDay(to),
  });
}

/**
 * The series when a new start is typed. As movingOccurrence, but another
 * date always moves all the times: it was typed on purpose. `recurrence` is
 * the rule as edited along with it.
 */
export function movingStart(event: SeriesFields, times: Times, recurrence: RecurrenceRule): MovedSeries["fields"] | null {
  const series = event.recurrence && seriesRules(event.recurrence, new Date(event.startTime));
  if (!series) return null;
  const moved = series[0]!;
  const to = moved.toRule(new Date(times.startTime)).getTime();
  const result = moveTime(event, series, {
    moved,
    time: to - startOfDay(to),
    days: (startOfDay(to) - startOfDay(moved.dtstart.getTime())) / DAY_MS,
    alone: false,
    times,
    ruleFrom: () => recurrence,
    grabbedDay: startOfDay(to),
  });
  return result.fields;
}

interface TimeMove {
  /** The time that is moved, one of the series' rules. */
  moved: SeriesRule;
  /** Its new time of day. */
  time: number;
  /** How many days later it goes. */
  days: number;
  /** Whether the other times stay on their days. */
  alone: boolean;
  /** Where the moved occurrence starts and ends. */
  times: Times;
  /** The rule for the new start, apart from its extra times. */
  ruleFrom: (start: Date) => RecurrenceRule;
  /** The day the moved occurrence goes to. */
  grabbedDay: number;
}

/** One of the times, before and after. */
interface Stream {
  before: SeriesRule;
  time: number;
  /** How many days later its occurrences are. */
  days: number;
  /** Its first and last occurrence, counted in the days the rule falls on
   * from the series' first. */
  first: number;
  last: number;
}

function moveTime(event: SeriesFields, series: SeriesRule[], move: TimeMove): MovedSeries {
  const own = series[0]!;
  const { recurrence, fromRule } = own;
  // Times that read the same are the same: a drag is finer than a minute.
  const minute = (ms: number) => Math.floor(ms / 60_000);
  const met = series.find((one) => one !== move.moved && minute(timeOf(one)) === minute(move.time));
  const time = met ? timeOf(met) : move.time;

  const streams = series.map((before): Stream => {
    const isMoved = before === move.moved;
    const apart = move.alone && isMoved ? move.days : 0;
    return {
      before,
      time: isMoved ? time : timeOf(before),
      days: move.alone && !isMoved ? 0 : move.days,
      first: (timeOf(before) < timeOf(own) ? 1 : 0) + apart,
      last: (recurrence.count ?? Infinity) - 1 + apart,
    };
  });
  /** The day of the series' first occurrence, if all the times moved. */
  const base = startOfDay(own.dtstart.getTime()) + (move.alone ? 0 : move.days * DAY_MS);
  const slot = (day: number, at: number) => base + day * DAY_MS + at;

  const wallStart = Math.min(...streams.map((one) => slot(one.first, one.time)));
  const firstDay = (startOfDay(wallStart) - base) / DAY_MS;
  const lastDay = Math.max(...streams.map((one) => one.last));
  const start = wallStart === own.dtstart.getTime() ? new Date(event.startTime) : fromRule(new Date(wallStart));

  const next: RecurrenceRule = { ...move.ruleFrom(start) };
  const extra = [...new Set(streams.map((one) => one.time))].sort((a, b) => a - b).filter((at) => slot(firstDay, at) !== wallStart);
  if (extra.length > 0) next.extraTimes = extra.map(localTime);
  else delete next.extraTimes;
  // The days its times now cover together.
  if (recurrence.count !== undefined && next.count === recurrence.count) next.count = lastDay - firstDay + 1;

  const from = new Date(event.startTime);
  // With another repeat chosen as well, which occurrence each skip and move
  // was for is a guess. They are left as they are.
  const { extraTimes: _before, count: _countBefore, ...ruleBefore } = event.recurrence!;
  const { extraTimes: _after, count: _countAfter, ...ruleAfter } = next;
  const follows = followsStart(ruleBefore, from, ruleAfter, start);
  const newSeries = seriesRules(next, start);
  const exceptions =
    follows && newSeries ? movedExceptions(event, series, newSeries, streams, { slot, firstDay, lastDay, moved: move.moved }) : {};

  const { startTime, endTime } = event;
  const durationMs = move.times.endTime ? Date.parse(move.times.endTime) - Date.parse(move.times.startTime) : null;
  const newStart = start.getTime() === from.getTime() ? startTime : start.toISOString();
  const newEnd = durationMs === null ? undefined : new Date(start.getTime() + durationMs).toISOString();
  const result = {
    startTime: newStart,
    endTime: endTime && newEnd && Date.parse(endTime) === Date.parse(newEnd) ? endTime : newEnd,
    ...exceptions,
  };
  const rule = untilFirst({ ...event, ...result, recurrence: next }, next);
  const fields = { ...result, recurrence: sameRule(rule, event.recurrence!) ? event.recurrence : rule };
  // What was checked off goes along, each with its own time of day. Two times
  // that became one can't both, so a new history starts.
  const history =
    met || !follows || !newSeries
      ? startingAgain(event, { ...event, ...fields }, new Date())
      : movedHistory(event, movedBy(event, own, newSeries[0]!, move.alone ? 0 : move.days), { ...event, ...fields }, {
          from: localTime(timeOf(move.moved)),
          to: localTime(time),
          days: move.alone ? move.days : 0,
        });
  return {
    fields: { ...fields, ...(history !== event.history && { history }) },
    landed: fromRule(new Date(move.grabbedDay + time)),
  };
}

/** The day an occurrence at the start's time went to, as for a skip of it. */
function movedBy(event: SeriesFields, own: SeriesRule, next: SeriesRule, days: number): Place {
  if (days === 0) return (occurrence) => occurrence;
  const before = alone(own, own.dtstart.getTime());
  const after = alone(next, own.dtstart.getTime() + days * DAY_MS);
  return (occurrence) => {
    const iso = occurrence.toISOString();
    return new Date(placement(before, after, [iso], event).place(iso) ?? occurrence);
  };
}

/** One time's rule on its own, for finding where its skips and moves go. */
function alone(series: SeriesRule, wallStart: number): SeriesRule {
  const at = wallStart - startOfDay(wallStart);
  return {
    ...series,
    dtstart: new Date(wallStart),
    notBefore: undefined,
    // A time the clocks skip reads an hour later than it is.
    toRule: (date) => {
      const wall = series.toRule(date);
      const meant = new Date(startOfDay(wall.getTime()) + at);
      return series.fromRule(meant).getTime() === date.getTime() ? meant : wall;
    },
  };
}

/**
 * The series' skips and moves, each with the occurrence it was for. They
 * belong to one time of day and follow that one.
 *
 * Where two times became one, an occurrence is skipped only if both were, so
 * that nothing disappears from the schedule. If one was moved, the time that
 * was already there decides, unless its occurrence was skipped.
 */
function movedExceptions(
  event: SeriesFields,
  series: SeriesRule[],
  newSeries: SeriesRule[],
  streams: Stream[],
  days: { slot: (day: number, at: number) => number; firstDay: number; lastDay: number; moved: SeriesRule }
): Exceptions {
  const { fromRule } = series[0]!;
  const skips = event.skippedOccurrences ?? [];
  const moves = event.occurrenceOverrides ?? [];
  const owners = (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? [] : atInstant(series, date);
  };
  const occurs = (time: number) => seriesOccursAt(newSeries, time, undefined);
  // For an occurrence the series doesn't have, or no longer: kept, unless it
  // would now apply to another one.
  const strays = (iso: string) => !occurs(new Date(iso).getTime());
  const keptSkips = skips.filter((iso) => owners(iso).length === 0 && strays(iso));
  const keptMoves = moves.filter((o) => owners(o.occurrence).length === 0 && strays(o.occurrence));

  interface Placed {
    skipped: Set<number>;
    moved: Map<number, OccurrenceOverride>;
    /** Where the series would now have this time and didn't. */
    absent: Set<number>;
  }
  const placed = streams.map((stream): Placed => {
    const result: Placed = { skipped: new Set(), moved: new Map(), absent: new Set() };
    const before = alone(stream.before, startOfDay(stream.before.dtstart.getTime()) + timeOf(stream.before));
    const after = alone(newSeries[0]!, startOfDay(before.dtstart.getTime()) + stream.days * DAY_MS + stream.time);
    const mine = (iso: string) => owners(iso).includes(stream.before);
    const [mySkips, myMoves] = [skips.filter(mine), moves.filter((o) => mine(o.occurrence))];
    if (mySkips.length > 0 || myMoves.length > 0) {
      const { place } = placement(before, after, [...mySkips, ...myMoves.map((o) => o.occurrence)], event);
      for (const iso of mySkips) {
        const target = place(iso);
        if (target !== undefined) result.skipped.add(target);
        else if (strays(iso)) keptSkips.push(iso);
      }
      for (const move of myMoves) {
        const target = place(move.occurrence);
        if (target !== undefined) result.moved.set(target, carriedMove(move, target, before, after));
        else if (strays(move.occurrence)) keptMoves.push(move);
      }
    }
    const leaveOut = (day: number) => result.absent.add(fromRule(new Date(days.slot(day, stream.time))).getTime());
    for (let day = days.firstDay; day < stream.first; day++) leaveOut(day);
    // Without a count there is no last day.
    if (Number.isFinite(days.lastDay)) for (let day = stream.last + 1; day <= days.lastDay; day++) leaveOut(day);
    return result;
  });

  const nextSkips = new Set<number>();
  const nextMoves: OccurrenceOverride[] = [];
  const addAbsent = (time: number) => occurs(time) && nextSkips.add(time);
  for (const at of new Set(streams.map((stream) => stream.time))) {
    const sharing = streams.flatMap((stream, i) => (stream.time === at ? [{ stream, ...placed[i]! }] : []));
    if (sharing.length === 1) {
      const [{ skipped, moved, absent }] = sharing as [(typeof sharing)[number]];
      skipped.forEach((time) => nextSkips.add(time));
      nextMoves.push(...moved.values());
      absent.forEach(addAbsent);
      continue;
    }
    // The one that was there first.
    const [stayed, came] = sharing.sort((a, b) => Number(a.stream.before === days.moved) - Number(b.stream.before === days.moved)) as [
      (typeof sharing)[number],
      (typeof sharing)[number],
    ];
    const isOut = (one: Placed, time: number) => one.skipped.has(time) || one.absent.has(time);
    for (const time of new Set([...stayed.skipped, ...stayed.absent, ...came.skipped, ...came.absent])) {
      if (!isOut(stayed, time) || !isOut(came, time)) continue;
      if (stayed.skipped.has(time) || came.skipped.has(time)) nextSkips.add(time);
      else addAbsent(time);
    }
    for (const [time, move] of stayed.moved) if (!isOut(stayed, time)) nextMoves.push(move);
    for (const [time, move] of came.moved) if (isOut(stayed, time) && !isOut(came, time)) nextMoves.push(move);
  }

  const result: Exceptions = {};
  const skippedOccurrences = [...keptSkips, ...[...nextSkips].sort((a, b) => a - b).map((time) => new Date(time).toISOString())];
  const occurrenceOverrides = [...keptMoves, ...nextMoves];
  if (!sameItems(skippedOccurrences, skips)) result.skippedOccurrences = skippedOccurrences;
  if (!sameItems(occurrenceOverrides, moves)) result.occurrenceOverrides = occurrenceOverrides;
  return result;
}

/** Whether two lists hold the same, in any order. */
function sameItems(a: unknown[], b: unknown[]): boolean {
  const items = (list: unknown[]) => list.map((item) => JSON.stringify(item)).sort().join();
  return a.length === b.length && items(a) === items(b);
}
