import { parseLocalTime, type OccurrenceOverride, type RecurrenceRule } from "@schedule-app/shared";
import { localTime, retimedHistory, startingAgain, timeOf, type Place } from "./occurrenceKeys.js";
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
  const from = startOfDay(toRule(grabbed).getTime()) + timeOf(moved);
  // A start that stays is the time itself, which a clock reads differently
  // on a day that skips it.
  const stays = Date.parse(times.startTime) === grabbed.getTime();
  const to = stays ? from : toRule(new Date(times.startTime)).getTime();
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

/** What was done to a series' extra times. */
export interface TimeEdits {
  /** Those changed, as stored, with their new time; null for a removed one. */
  changed: Map<string, string | null>;
  added: string[];
}

/**
 * The series when a new start is typed, or its extra times are edited. As
 * movingOccurrence, but another date always moves all the times: it was
 * typed on purpose. `recurrence` is the rule as edited along with it.
 */
export function movingStart(
  event: SeriesFields,
  times: Times,
  recurrence: RecurrenceRule,
  edits?: TimeEdits
): MovedSeries["fields"] | null {
  const series = event.recurrence && seriesRules(event.recurrence, new Date(event.startTime));
  if (!series) return null;
  const moved = series[0]!;
  const to = moved.toRule(new Date(times.startTime)).getTime();
  const changed = new Map([...(edits?.changed ?? [])].map(([was, now]) => [parseLocalTime(was), now] as const));
  const result = moveTime(event, series, {
    moved,
    time: to - startOfDay(to),
    days: (startOfDay(to) - startOfDay(moved.dtstart.getTime())) / DAY_MS,
    alone: false,
    times,
    ruleFrom: () => recurrence,
    grabbedDay: startOfDay(to),
    retimed: new Map(
      series.slice(1).flatMap((one) => {
        const now = changed.get(timeOf(one));
        return now === undefined ? [] : [[one, parseLocalTime(now)] as const];
      })
    ),
    untilTyped: true,
    added: edits?.added.flatMap((time) => parseLocalTime(time) ?? []),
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
  /** Other times that change as well, on their own days; null removes one. */
  retimed?: Map<SeriesRule, number | null>;
  /** New times of day. */
  added?: number[];
  /** Whether the end of the repeat was chosen along with this, and so isn't
   * moved: the panel says so if nothing is left. */
  untilTyped?: boolean;
}

/** One of the times, before and after. */
interface Stream {
  before: SeriesRule;
  /** Whether its time of day changes. */
  changed: boolean;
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
  const goesTo = (one: SeriesRule) => (one === move.moved ? move.time : (move.retimed?.get(one) ?? timeOf(one)));
  const changes = (one: SeriesRule) => goesTo(one) !== timeOf(one);
  // Times that read the same are the same: a drag is finer than a minute.
  // The ones that stay come first, and the others join them.
  const minute = (ms: number) => Math.floor(ms / 60_000);
  const kept = series.filter((one) => move.retimed?.get(one) !== null);
  const newTimes = new Map<SeriesRule, number>();
  for (const one of [...kept].sort((a, b) => Number(changes(a)) - Number(changes(b)))) {
    const met = changes(one) ? [...newTimes.values()].find((at) => minute(at) === minute(goesTo(one))) : undefined;
    newTimes.set(one, met ?? goesTo(one));
  }
  const time = newTimes.get(move.moved)!;

  const streams = kept.map((before): Stream => {
    const isMoved = before === move.moved;
    const apart = move.alone && isMoved ? move.days : 0;
    return {
      before,
      changed: changes(before),
      time: newTimes.get(before)!,
      days: move.alone && !isMoved ? 0 : move.days,
      first: (timeOf(before) < timeOf(own) ? 1 : 0) + apart,
      last: (recurrence.count ?? Infinity) - 1 + apart,
    };
  });
  /** How many days later all the times go. */
  const common = move.alone ? 0 : move.days;
  /** The day of the series' first occurrence, if all the times moved. */
  const base = startOfDay(own.dtstart.getTime()) + common * DAY_MS;
  const slot = (day: number, at: number) => base + day * DAY_MS + at;

  const wallStart = Math.min(...streams.map((one) => slot(one.first, one.time)));
  const firstDay = (startOfDay(wallStart) - base) / DAY_MS;
  const lastDay = Math.max(...streams.map((one) => one.last));
  const start = wallStart === own.dtstart.getTime() ? new Date(event.startTime) : fromRule(new Date(wallStart));

  const next: RecurrenceRule = { ...move.ruleFrom(start) };
  const all = new Set(streams.map((one) => one.time));
  for (const at of move.added ?? []) if (![...all].some((other) => minute(other) === minute(at))) all.add(at);
  const extra = [...all].sort((a, b) => a - b).filter((at) => slot(firstDay, at) !== wallStart);
  if (extra.length > 0) next.extraTimes = extra.map(localTime);
  else delete next.extraTimes;
  // The days its times now cover together.
  if (recurrence.count !== undefined && next.count === recurrence.count) next.count = lastDay - firstDay + 1;

  const from = new Date(event.startTime);
  // With another repeat chosen as well, which occurrence each skip and move
  // was for is a guess. They are left as they are.
  // When it ends doesn't matter to that.
  const { extraTimes: _before, count: _countBefore, until: _untilBefore, ...ruleBefore } = event.recurrence!;
  const { extraTimes: _after, count: _countAfter, until: _untilAfter, ...ruleAfter } = next;
  const follows = followsStart(ruleBefore, from, ruleAfter, start);
  const newSeries = seriesRules(next, start);
  const exceptions =
    follows && newSeries ? movedExceptions(event, series, newSeries, streams, { slot, firstDay, lastDay }) : {};

  const { startTime, endTime } = event;
  const durationMs = move.times.endTime ? Date.parse(move.times.endTime) - Date.parse(move.times.startTime) : null;
  const newStart = start.getTime() === from.getTime() ? startTime : start.toISOString();
  const newEnd = durationMs === null ? undefined : new Date(start.getTime() + durationMs).toISOString();
  const result = {
    startTime: newStart,
    endTime: endTime && newEnd && Date.parse(endTime) === Date.parse(newEnd) ? endTime : newEnd,
    ...exceptions,
  };
  const rule = move.untilTyped ? next : untilFirst({ ...event, ...result, recurrence: next }, next);
  const fields = { ...result, recurrence: sameRule(rule, event.recurrence!) ? event.recurrence : rule };
  // What was checked off goes along, each with its own time of day. Of times
  // that became one only the first can.
  const taken = new Set<number>();
  const renamed = [...streams]
    .sort((a, b) => Number(a.changed) - Number(b.changed))
    .map((one) => {
      const joins = taken.has(one.time);
      taken.add(one.time);
      return { from: localTime(timeOf(one.before)), to: joins ? null : localTime(one.time), days: one.days - common };
    });
  for (const one of series) if (!kept.includes(one)) renamed.push({ from: localTime(timeOf(one)), to: null, days: 0 });
  const after = { ...event, ...fields };
  const history =
    !follows || !newSeries
      ? startingAgain(event, after, new Date())
      : retimedHistory(event, movedBy(event, own, newSeries[0]!, common), after, renamed, all.size > taken.size, new Date());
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
 * Where times became one, an occurrence is skipped only if all of them were,
 * so that nothing disappears from the schedule. If one was moved, the time
 * that was already there decides, unless its occurrence was skipped.
 */
function movedExceptions(
  event: SeriesFields,
  series: SeriesRule[],
  newSeries: SeriesRule[],
  streams: Stream[],
  days: { slot: (day: number, at: number) => number; firstDay: number; lastDay: number }
): Exceptions {
  const { fromRule } = series[0]!;
  const skips = event.skippedOccurrences ?? [];
  const moves = event.occurrenceOverrides ?? [];
  // Asked for every time of day, about each of what can be thousands.
  const known = new Map<string, SeriesRule[]>();
  const owners = (iso: string) => {
    let found = known.get(iso);
    if (!found) {
      const date = new Date(iso);
      found = Number.isNaN(date.getTime()) ? [] : atInstant(series, date);
      known.set(iso, found);
    }
    return found;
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
    // The one that was there first decides, unless it has no occurrence.
    sharing.sort((a, b) => Number(a.stream.changed) - Number(b.stream.changed));
    const isOut = (one: Placed, time: number) => one.skipped.has(time) || one.absent.has(time);
    for (const time of new Set(sharing.flatMap((one) => [...one.skipped, ...one.absent]))) {
      if (!sharing.every((one) => isOut(one, time))) continue;
      if (sharing.some((one) => one.skipped.has(time))) nextSkips.add(time);
      else addAbsent(time);
    }
    for (const time of new Set(sharing.flatMap((one) => [...one.moved.keys()]))) {
      const move = sharing.find((one) => !isOut(one, time))?.moved.get(time);
      if (move) nextMoves.push(move);
    }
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
