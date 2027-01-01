import { MAX_HISTORY_ERAS, type HistoryEra, type RecurrenceRule } from "@schedule-app/shared";
import {
  DAY_MS,
  atInstant,
  exceptionsFollowingStart,
  followsStart,
  onClock,
  sameRule,
  seriesRules,
  startOfDay,
  zoneOf,
  type SeriesFields,
  type SeriesRule,
} from "./recurrence.js";
import { dayKey } from "./stateFile.js";

/**
 * Under which name the check-off of one occurrence is kept
 * (docs/plans/checkoffs.md, "Bitmaps").
 *
 * The name has to stay the same when the series is moved, and nobody can
 * change it in someone else's file. So it is a day: the one the occurrence
 * would be on if the series had never been moved. How far that is, is part of
 * the item (HistoryEra). Of a monthly or yearly repeat it is the month or the
 * year, since moving "the first Monday" moves each month by another number of
 * days. Repeats by the hour or minute have no day, and use a time.
 */

type Unit = HistoryEra["unit"];

interface Known {
  series: SeriesRule[];
  /** The last is the current one. */
  eras: HistoryEra[];
  /** The names worked out so far. */
  names: Map<number, string>;
}

/** Whether a monthly or yearly rule falls on one day in each. */
function onceEach(rule: RecurrenceRule): boolean {
  if (rule.freq === "YEARLY" && (rule.byMonth?.length ?? 1) > 1) return false;
  if (rule.bySetPos) return rule.bySetPos.length === 1;
  return !rule.byDay && (rule.byMonthDay?.length ?? 1) === 1;
}

function unitOf({ recurrence: rule }: SeriesRule): Unit {
  if (rule.freq === "HOURLY" || rule.freq === "MINUTELY") return "time";
  if (rule.freq === "MONTHLY" && onceEach(rule)) return "month";
  if (rule.freq === "YEARLY" && onceEach(rule)) return "year";
  return "day";
}

/** The day, month or year of an instant on the series' clock. */
function indexOf(series: SeriesRule, unit: Unit, instant: Date): number {
  if (unit === "time") return instant.getTime();
  const wall = series.toRule(instant);
  if (unit === "day") return Math.floor(wall.getTime() / DAY_MS);
  return unit === "year" ? wall.getUTCFullYear() : wall.getUTCFullYear() * 12 + wall.getUTCMonth();
}

function newEra(id: number, series: SeriesRule[], start: Date, since?: Date): HistoryEra {
  const own = series[0]!;
  const unit = unitOf(own);
  const { freq, interval } = own.recurrence;
  return {
    id,
    ...(since && { since: since.toISOString() }),
    unit,
    from: indexOf(own, unit, start),
    ...(freq === "WEEKLY" && interval > 1 && { weeks: interval }),
  };
}

// Asked for every occurrence in view, on every frame while the view moves.
const known = new WeakMap<SeriesFields, Known | null>();

function about(event: SeriesFields): Known | null {
  let found = known.get(event);
  if (found === undefined) {
    const start = new Date(event.startTime);
    const series = event.recurrence ? seriesRules(event.recurrence, start) : null;
    if (!series) found = null;
    else {
      const eras = event.history ?? [];
      const last = eras.at(-1);
      // A version that doesn't know about this may have changed the repeat.
      const fits = last?.unit === unitOf(series[0]!);
      found = { series, eras: fits ? eras : [...eras, newEra(nextId(eras), series, start)], names: new Map() };
    }
    known.set(event, found);
  }
  return found;
}

const nextId = (eras: readonly HistoryEra[]) => Math.max(-1, ...eras.map((era) => era.id)) + 1;

/** The time of day of one of a series' rules, in ms since midnight. */
export function timeOf(series: SeriesRule): number {
  const wall = series.dtstart.getTime();
  return wall - startOfDay(wall);
}

/** `ms` since midnight as an extra time is stored. */
export function localTime(ms: number): string {
  const text = new Date(ms).toISOString().slice(11, 23);
  return text.endsWith(":00.000") ? text.slice(0, 5) : text.endsWith(".000") ? text.slice(0, 8) : text;
}

/** Which of a series' times of day an occurrence has. */
function timeAt(series: SeriesRule[], occurrence: Date): string {
  const wall = series[0]!.toRule(occurrence).getTime();
  // Only where the clocks skip a time does it read as another.
  const read = series.find((one) => timeOf(one) === wall - startOfDay(wall));
  return localTime(timeOf(read ?? atInstant(series, occurrence)[0] ?? series[0]!));
}

/**
 * The name for an occurrence, by the start the series gives it. "" for an
 * item that doesn't repeat.
 */
export function occurrenceKey(event: SeriesFields, occurrence: Date): string {
  const found = about(event);
  if (!found) return "";
  const { names } = found;
  const at = occurrence.getTime();
  let name = names.get(at);
  if (name === undefined) {
    // Scrolling through years of something frequent would keep them all.
    if (names.size >= MAX_NAMES) names.clear();
    names.set(at, (name = nameFor(found, occurrence)));
  }
  return name;
}

const MAX_NAMES = 5_000;

function nameFor({ series, eras }: Known, occurrence: Date): string {
  const current = eras.at(-1)!;
  let at = eras.length - 1;
  while (at > 0 && eras[at]!.since && occurrence.getTime() < new Date(eras[at]!.since!).getTime()) at--;
  // What was checked off before the repeat changed is read as it was then,
  // where the two can be compared.
  const earlier = at < eras.length - 1 ? eras[at]! : null;
  const same = earlier && (earlier.unit === current.unit || (earlier.unit === "day" && current.unit !== "time"));
  return (same ? keyIn(earlier, series, occurrence, false) : null) ?? keyIn(current, series, occurrence, true)!;
}

/** Null for what an earlier repeat didn't have: another time of day, or a week
 * that it skipped. Nobody can have checked that off then, and it would get
 * the name of its neighbour. */
function keyIn(era: HistoryEra, series: SeriesRule[], occurrence: Date, current: boolean): string | null {
  const own = series[0]!;
  let name = "";
  let moved = era.moved ?? 0;
  if (era.times || (current && series.length > 1)) {
    const time = timeAt(series, occurrence);
    const known = era.times?.find((one) => one.at === time);
    if (!known && !current) return null;
    name = `.${known?.name ?? time}`;
    moved += known?.moved ?? 0;
  } else if (series.length > 1 && timeAt(series, occurrence) !== localTime(timeOf(own))) {
    return null;
  }
  let index = indexOf(own, era.unit, occurrence) - moved;
  if (era.unit === "time") return listKey(era, index);
  if (era.weeks) {
    // Moved by some days, an occurrence can cross into a week that the series
    // skips, and is then in the next one that it doesn't. Counted from the
    // first start in rounds, and days within them, it stays the same.
    const days = index - era.from;
    const week = Math.floor(days / 7);
    const { freq, interval } = own.recurrence;
    const sameWeeks = current || (freq === "WEEKLY" && interval === era.weeks);
    if (!sameWeeks && week % era.weeks !== 0) return null;
    const round = Math.floor(week / era.weeks);
    index = era.from + round * era.weeks * 7 + (days - week * 7);
  }
  const date =
    era.unit === "day" ? new Date(index * DAY_MS) : era.unit === "month" ? new Date(Date.UTC(2000, index - 24_000)) : new Date(Date.UTC(index, 0));
  const year = date.getUTCFullYear();
  // Only these have a place in a year's row.
  if (!(year >= 1000 && year <= 9999)) return listKey(era, index) + name;
  return dayKey(date.toISOString().slice(0, 10), `${era.id}${name}`);
}

const listKey = (era: HistoryEra, index: number) => `${era.id}~${index.toString(36)}`;

/** What is counted apart: a series, or each of its times of day. Null for an
 * item that doesn't repeat. */
export function countedApart(event: SeriesFields) {
  const found = about(event);
  if (!found) return null;
  const { series, eras } = found;
  const since = eras.at(-1)!.since;
  return {
    /** By the hour or minute, so it isn't one thing a day. */
    withinDay: unitOf(series[0]!) === "time",
    /** When this repeat was chosen, if it wasn't the first. */
    since: since ? new Date(since) : null,
    times: series.length,
    timeOf: (occurrence: Date) => (series.length > 1 ? timeAt(series, occurrence) : ""),
  };
}

// --- When the item changes ---------------------------------------------------

/** What to keep of the rule when comparing: when it ends doesn't matter, and
 * its times of day are compared apart. */
function pattern({ until: _until, count: _count, extraTimes: _times, ...rule }: RecurrenceRule): RecurrenceRule {
  return rule;
}

/** Whether `after` is still the repeat that was chosen before: the same one,
 * following its start or read on another clock. */
function samePattern(before: RecurrenceRule, from: Date, after: RecurrenceRule, to: Date): boolean {
  const follows = (a: RecurrenceRule, start: Date, b: RecurrenceRule, end: Date) =>
    sameRule(a, b) || (start.getTime() !== end.getTime() && followsStart(a, start, b, end));
  if (follows(before, from, after, to)) return true;
  const [zoneBefore, zoneAfter] = [zoneOf(before), zoneOf(after)];
  if (zoneBefore === zoneAfter) return false;
  if (zoneBefore && zoneAfter) return follows({ ...before, tzid: zoneAfter }, from, after, to);
  // One without a zone gained it, or lost it when that was undone.
  if (zoneAfter) {
    const zoned = onClock(before, from, zoneAfter);
    return zoned !== null && follows(zoned, from, after, to);
  }
  const zoned = onClock(after, to, zoneBefore);
  return zoned !== null && follows(zoned, to, before, from);
}

/** Where an occurrence of a series goes when that is moved. */
export type Place = (occurrence: Date) => Date;

/** `eras` after their series, which started at `from`, moved. */
function shifted(eras: HistoryEra[], before: SeriesRule, from: Date, after: SeriesRule, place: Place): HistoryEra[] {
  const by = (unit: Unit, occurrence = from) =>
    indexOf(after, unit, place(occurrence)) - indexOf(before, unit, occurrence);
  const days = by("day");
  return eras.map((era, i) => {
    // The rounds of an "every few weeks" are counted from its first start.
    // That may have gone further than where the series starts now.
    const first =
      era.weeks && i === eras.length - 1
        ? before.fromRule(new Date((era.from + (era.moved ?? 0)) * DAY_MS + timeOf(before)))
        : from;
    const moved = (era.moved ?? 0) + by(era.unit, first);
    const { moved: _moved, ...rest } = era;
    return {
      ...rest,
      ...(era.since && { since: new Date(new Date(era.since).getTime() + days * DAY_MS).toISOString() }),
      ...(moved && { moved }),
    };
  });
}

/** With every time of day named. */
function withTimes(era: HistoryEra, series: SeriesRule[]): HistoryEra {
  if (series.length === 1) return era;
  const times = series.map((one) => {
    const at = localTime(timeOf(one));
    return era.times?.find((known) => known.at === at) ?? { at, name: at };
  });
  return { ...era, times };
}

/** The history once another repeat is chosen: a new one starts `now`. The old
 * one is still read for what came before. */
export function startingAgain(before: SeriesFields | null, after: SeriesFields, now: Date): HistoryEra[] | undefined {
  const start = new Date(after.startTime);
  const series = after.recurrence ? seriesRules(after.recurrence, start) : null;
  if (!series) return before?.history;
  const found = before && about(before);
  const eras = found ? [...found.eras.slice(0, -1), withTimes(found.eras.at(-1)!, found.series)] : (before?.history ?? []);
  return [...eras, newEra(nextId(eras), series, start, now)].slice(-MAX_HISTORY_ERAS);
}

/**
 * The `history` for `after`, which `before` was changed to. The same one when
 * nothing about it changes.
 *
 * How far the series moved is asked of the code that moves its skipped dates,
 * so that a check-off always stays with the occurrence that a skip would.
 */
export function historyFollowing(before: SeriesFields, after: SeriesFields, now: Date): HistoryEra[] | undefined {
  if (!after.recurrence) return before.history;
  const found = about(before);
  const [from, to] = [new Date(before.startTime), new Date(after.startTime)];
  const next = seriesRules(after.recurrence, to);
  if (!found || !next) return startingAgain(before, after, now);
  const times = (series: SeriesRule[]) => (series.length > 1 ? series.map(timeOf).sort((a, b) => a - b).join() : "");
  const [ruleBefore, ruleAfter] = [pattern(before.recurrence!), pattern(after.recurrence)];
  if (times(found.series) !== times(next) || !samePattern(ruleBefore, from, ruleAfter, to)) {
    return startingAgain(before, after, now);
  }
  const place = (occurrence: Date) => {
    const { skippedOccurrences: moved } = exceptionsFollowingStart(
      { startTime: before.startTime, recurrence: ruleBefore, skippedOccurrences: [occurrence.toISOString()] },
      after.startTime,
      ruleAfter
    );
    return moved === undefined ? occurrence : moved[0] ? new Date(moved[0]) : to;
  };
  return movedHistory(before, place, after);
}

/** A time of day that became another one, and went `days` further than the
 * others. Null for one that is gone. */
export interface Renamed {
  from: string;
  to: string | null;
  days: number;
}

/** An era's times of day after some became others. Each keeps its name. */
function renamedTimes(known: NonNullable<HistoryEra["times"]>, renamed: Renamed[]): NonNullable<HistoryEra["times"]> {
  return known.flatMap((one) => {
    const change = renamed.find(({ from }) => from === one.at);
    if (!change) return [one];
    if (change.to === null) return [];
    const moved = (one.moved ?? 0) + change.days;
    return [{ at: change.to, name: one.name, ...(moved && { moved }) }];
  });
}

/**
 * The `history` of a series with several times of day, each of which became
 * the one that `renamed` says. With one gone, or another `added`, a new
 * history starts. What came before is still read, each by its own time.
 */
export function retimedHistory(
  before: SeriesFields,
  place: Place,
  after: SeriesFields,
  renamed: Renamed[],
  added: boolean,
  now: Date
): HistoryEra[] | undefined {
  if (!added && renamed.every(({ to }) => to !== null)) return movedHistory(before, place, after, renamed);
  const found = about(before);
  const start = new Date(after.startTime);
  const next = after.recurrence && seriesRules(after.recurrence, start);
  if (!found || !next) return startingAgain(before, after, now);
  const own = found.series[0]!;
  const named = [...found.eras.slice(0, -1), withTimes(found.eras.at(-1)!, found.series)];
  const eras = shifted(named, own, new Date(before.startTime), next[0]!, place).map((era) =>
    era.times ? { ...era, times: renamedTimes(era.times, renamed) } : era
  );
  return [...eras, newEra(nextId(eras), next, start, now)].slice(-MAX_HISTORY_ERAS);
}

/** The `history` of a series whose occurrences went where `place` says, and
 * its times of day to those in `renamed`. */
export function movedHistory(
  before: SeriesFields,
  place: Place,
  after: SeriesFields,
  renamed: Renamed[] = []
): HistoryEra[] | undefined {
  const found = about(before);
  const next = after.recurrence && seriesRules(after.recurrence, new Date(after.startTime));
  if (!found || !next) return before.history;
  const own = found.series[0]!;
  const start = new Date(before.startTime);
  const unit = unitOf(own);
  const stays =
    indexOf(own, unit, start) === indexOf(next[0]!, unit, place(start)) &&
    indexOf(own, "day", start) === indexOf(next[0]!, "day", new Date(after.startTime));
  if (stays && renamed.every((time) => time.from === time.to && time.days === 0)) return before.history;
  // Earlier repeats had these times too, if they had several.
  const eras = shifted(found.eras, own, start, next[0]!, place).map((era) =>
    era.times ? { ...era, times: renamedTimes(era.times, renamed) } : era
  );
  if (renamed.length > 0 && found.series.length > 1) {
    const { times: _times, ...last } = eras.pop()!;
    // One that has its first name needs no record.
    const times = renamedTimes(withTimes(found.eras.at(-1)!, found.series).times!, renamed).filter(
      (one) => one.at !== one.name || one.moved
    );
    eras.push({ ...last, ...(times.length > 0 && { times }) });
  }
  // Moved back, it needs no record.
  const [only] = eras;
  const [first] = found.eras;
  if (eras.length === 1 && only!.id === 0 && !only!.since && !only!.moved && !only!.times) {
    if (!first!.weeks || only!.from === indexOf(next[0]!, unit, new Date(after.startTime))) return undefined;
  }
  return eras;
}
