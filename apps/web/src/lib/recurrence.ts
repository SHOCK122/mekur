import { RRule, Weekday as RRuleWeekday } from "rrule";
import {
  type HistoryEra,
  MAX_OCCURRENCE_OVERRIDES,
  RecurrenceRuleSchema,
  MAX_EXTRA_TIMES,
  isValidTimeZone,
  parseLocalTime,
  type OccurrenceOverride,
  type RecurrenceRule,
  type Weekday,
} from "@schedule-app/shared";
import { instantFromWallClock, wallClockAsUtc, wallClockConverter } from "./zonedTime.js";

const FREQ_MAP: Record<RecurrenceRule["freq"], number> = {
  MINUTELY: RRule.MINUTELY,
  HOURLY: RRule.HOURLY,
  DAILY: RRule.DAILY,
  WEEKLY: RRule.WEEKLY,
  MONTHLY: RRule.MONTHLY,
  YEARLY: RRule.YEARLY,
};

const WEEKDAY_MAP: Record<Weekday, RRuleWeekday> = {
  MO: RRule.MO,
  TU: RRule.TU,
  WE: RRule.WE,
  TH: RRule.TH,
  FR: RRule.FR,
  SA: RRule.SA,
  SU: RRule.SU,
};

export interface Occurrence {
  start: Date;
  /** Null for open-ended events. */
  end: Date | null;
  /** True when this occurrence was skipped. Callers decide whether to
   * render it (dimmed, behind a "show skipped" toggle) or omit it. */
  skipped: boolean;
  /** The start the series rule gives this occurrence, which identifies it
   * (iCalendar RECURRENCE-ID). Equal to `start` unless it was moved. Skips
   * and moves are recorded against this, not against `start`. */
  recurrenceId: Date;
  /** True when this occurrence was moved to other times (see
   * occurrenceOverrides). */
  moved: boolean;
}

/** Hard ceiling on how many occurrences a single event can contribute to a
 * display window. Without this, a rule like "every 1 minute" expanded over
 * a multi-month window would generate hundreds of thousands of rows and
 * freeze the UI. 500 is generous for any real calendar use while staying
 * cheap to render. */
const MAX_OCCURRENCES_PER_EVENT = 500;

/** How far back, in repetitions of a fixed-length series, to look for an
 * occurrence still in progress at the start of the window. Only the latest
 * such occurrence is needed (see expandOccurrences), so this only matters
 * when the most recent ones were all skipped; it bounds the walk for a
 * long event repeating far more often than it lasts (a day-long event
 * every minute would otherwise walk 1,440 repeats per expansion). */
const IN_PROGRESS_LOOKBACK_PERIODS = 100;

/**
 * Expands a single event + its optional recurrence rule into the concrete
 * occurrences that overlap [rangeStart, rangeEnd]: those starting inside
 * it, plus one still in progress at rangeStart. All occurrences share the
 * same underlying event id: edits act on the whole series, and a single
 * occurrence can be skipped (skippedOccurrences) or moved to other times
 * (occurrenceOverrides). A moved occurrence is shown where it was moved
 * to, whether or not its original slot is in the window, and only while
 * the series still occurs at its original time: an override left behind
 * by a change to the series is ignored. A skip wins over a move.
 *
 * Of the occurrences in progress at rangeStart, only the latest is
 * returned. Repeats of one series share a duration, so the latest-starting
 * one also ends last, and every earlier one in progress is drawn entirely
 * underneath it in the series' single row. Skipped repeats don't count:
 * with `includeSkipped`, a later skipped one is returned as well as (not
 * instead of) the latest one actually taking place.
 *
 * Open-ended occurrences have no end to overlap with, so they are kept
 * only while their start is in the window -- otherwise every open-ended
 * repeat that ever began would count as "in progress" forever.
 */
/** What expansion reads from an event. */
export interface SeriesFields {
  startTime: string;
  /** Absent for open-ended events. */
  endTime?: string;
  recurrence?: RecurrenceRule;
  skippedOccurrences?: string[];
  occurrenceOverrides?: OccurrenceOverride[];
  /** See occurrenceKeys.ts. */
  history?: HistoryEra[];
}

export function expandOccurrences(
  event: SeriesFields,
  rangeStart: Date,
  rangeEnd: Date,
  options: { includeSkipped?: boolean } = {}
): Occurrence[] {
  const start = new Date(event.startTime);
  // An open-ended event has no duration to preserve across occurrences;
  // callers render it as extending to the edge of the view instead.
  const end = event.endTime ? new Date(event.endTime) : null;
  const durationMs = end ? end.getTime() - start.getTime() : null;

  // Compared by timestamp rather than string, so an exception recorded in
  // a different ISO format still matches the occurrence it refers to.
  const skipped = new Set((event.skippedOccurrences ?? []).map((iso) => new Date(iso).getTime()));
  const isSkipped = (date: Date) => skipped.has(date.getTime());

  const keep = (occurrence: Occurrence) =>
    options.includeSkipped ? true : !occurrence.skipped;

  if (!event.recurrence) {
    if (!overlapsWindow(start, end, rangeStart, rangeEnd)) return [];
    // Skips belong to a series. One left from before the repeat was turned
    // off doesn't hide the event.
    return [{ start, end, skipped: false, recurrenceId: start, moved: false }];
  }

  // How long before the window an occurrence may start and still be in
  // progress at its start.
  const lookbackMs = durationMs !== null && durationMs > 0 ? durationMs : 0;

  const series = seriesRules(event.recurrence, start);
  if (!series) return [];

  // Skipped occurrences stay where the rule puts them (so they can be
  // shown dimmed there), even if they were also moved.
  const moves = new Map([...usableOverrides(event.occurrenceOverrides)].filter(([id]) => !skipped.has(id)));
  const isMoved = (date: Date) => moves.has(date.getTime());

  // Each time of day has its own rule. Their results are merged, and what
  // comes after the 500th occurrence so far isn't looked for in the rest.
  const inProgress: InProgress = { latest: null, latestSkipped: null };
  let inside: Date[] = [];
  let until = rangeEnd;
  for (const one of series) {
    const found = lookingBack(one, lookbackMs, (back) =>
      collectBounded(one, rangeStart, until, lookbackMs, back, isSkipped, isMoved)
    );
    inProgress.latest = later(inProgress.latest, found.inProgress.latest);
    inProgress.latestSkipped = later(inProgress.latestSkipped, found.inProgress.latestSkipped);
    inside = inside.length === 0 ? found.inside : inOrder([...inside, ...found.inside]).slice(0, MAX_OCCURRENCES_PER_EVENT);
    if (inside.length === MAX_OCCURRENCES_PER_EVENT) until = inside[inside.length - 1]!;
  }
  const before = [inProgress.latest, options.includeSkipped ? inProgress.latestSkipped : null].filter(
    (d): d is Date => d !== null
  );

  const fromRuleOccurrences = [...before, ...inside].map((occurrenceStart) => ({
    start: occurrenceStart,
    end: durationMs === null ? null : new Date(occurrenceStart.getTime() + durationMs),
    skipped: isSkipped(occurrenceStart),
    recurrenceId: occurrenceStart,
    moved: false,
  }));

  const moved: Occurrence[] = [];
  for (const [id, move] of moves) {
    if (!overlapsWindow(move.start, move.end, rangeStart, rangeEnd)) continue;
    if (!seriesOccursAt(series, id, event.occurrenceOverrides)) continue;
    moved.push({ start: move.start, end: move.end, skipped: false, recurrenceId: new Date(id), moved: true });
  }

  return [...fromRuleOccurrences, ...moved]
    .filter(keep)
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .slice(0, MAX_OCCURRENCES_PER_EVENT);
}

/** Whether something from `start` to `end` belongs in the window: it
 * starts inside it, or is in progress at its start. Open-ended ones only
 * while starting inside, or every one that ever began would count. */
function overlapsWindow(start: Date, end: Date | null, rangeStart: Date, rangeEnd: Date): boolean {
  const startsInside = start >= rangeStart && start <= rangeEnd;
  const inProgress = start < rangeStart && end !== null && end > rangeStart;
  return startsInside || inProgress;
}

const later = (a: Date | null, b: Date | null): Date | null => (a && b ? (a > b ? a : b) : (a ?? b));

/** The dates in order, each instant once: on the night clocks go forward,
 * 02:30 and 03:30 are the same moment. */
function inOrder(dates: Date[]): Date[] {
  return dates.sort((a, b) => a.getTime() - b.getTime()).filter((date, i) => date.getTime() !== dates[i - 1]?.getTime());
}

/** A series' rule for one of its times of day, ready to run. */
export interface SeriesRule {
  recurrence: RecurrenceRule;
  ruleOptions: Partial<ConstructorParameters<typeof RRule>[0]>;
  /** The series' start, as the rule sees it. For an extra time, that time
   * on the start's day. */
  dtstart: Date;
  /** Set for an extra time: the start itself, before which the series has
   * no occurrences. */
  notBefore?: Date;
  /** Null for months and years, which vary in length. */
  cycle: Cycle | null;
  /** Maps an instant to the rule's clock, and back. */
  toRule: (date: Date) => Date;
  fromRule: (date: Date) => Date;
}

/** The rule for a series starting at `start`, or null when it never
 * occurs. */
function seriesRule(rule: RecurrenceRule, start: Date): SeriesRule | null {
  const recurrence = usableRule(rule);
  // A rule with a time zone is evaluated on that zone's wall clock: rrule
  // only knows UTC, so it is handed wall-clock readings dressed as UTC
  // ("floating" times) and each result is mapped back to a real instant.
  // Without one, the rule runs in UTC as it always has.
  //
  // A local time the clocks skip is moved forward (02:30 becomes 03:30).
  // RFC 5545 says both that (3.3.5) and to leave the occurrence out
  // (3.3.10); a daily reminder shouldn't vanish for a day.
  const tz = recurrence.tzid;
  const toRule = tz ? (d: Date) => wallClockAsUtc(d, tz) : (d: Date) => d;
  const fromRule = tz ? wallClockConverter(tz) : (d: Date) => d;

  const ruleOptions = {
    freq: FREQ_MAP[recurrence.freq],
    interval: recurrence.interval,
    byweekday: recurrence.byDay?.map((d) => WEEKDAY_MAP[d]),
    bymonthday: recurrence.byMonthDay,
    bymonth: recurrence.byMonth,
    bysetpos: recurrence.bySetPos,
    count: recurrence.count,
    until: recurrence.until ? toRule(new Date(recurrence.until)) : undefined,
  };
  const dtstart = toRule(start);
  const cycle = cycleOf(recurrence, dtstart);
  if (cycle?.occurrences === 0 || !everOccurs(ruleOptions, dtstart)) return null;
  return { recurrence, ruleOptions, dtstart, cycle, toRule, fromRule };
}

/** The rules of a series starting at `start`, one for each time of day it
 * has, its start's first. Null when it never occurs. They fall on the same
 * days, so what is known about one (`cycle`) holds for all. */
export function seriesRules(rule: RecurrenceRule, start: Date): SeriesRule[] | null {
  const own = seriesRule(rule, start);
  if (!own) return null;
  const day = startOfDay(own.dtstart.getTime());
  const extra = (own.recurrence.extraTimes ?? [])
    .map((time) => new Date(day + parseLocalTime(time)!))
    .filter((dtstart) => dtstart.getTime() !== own.dtstart.getTime());
  return [own, ...extra.map((dtstart) => ({ ...own, dtstart, notBefore: own.dtstart }))];
}

/** Midnight of the day a wall-clock reading is on. */
export function startOfDay(wall: number): number {
  return Math.floor(wall / DAY_MS) * DAY_MS;
}

/** An override's times, parsed. */
interface Move {
  start: Date;
  end: Date | null;
  override: OccurrenceOverride;
}

/** The overrides that can be read, keyed by the occurrence they move: at
 * most MAX_OCCURRENCE_OVERRIDES, with readable times that end after they
 * start. The first override of an occurrence wins. */
function usableOverrides(overrides: OccurrenceOverride[] | undefined): Map<number, Move> {
  const moves = new Map<number, Move>();
  if (!Array.isArray(overrides)) return moves;
  for (const override of overrides.slice(0, MAX_OCCURRENCE_OVERRIDES)) {
    if (typeof override !== "object" || override === null) continue;
    const id = new Date(override.occurrence).getTime();
    const start = new Date(override.startTime);
    const end = override.endTime === undefined ? null : new Date(override.endTime);
    if (Number.isNaN(id) || Number.isNaN(start.getTime())) continue;
    if (end !== null && !(end > start)) continue;
    if (moves.has(id)) continue;
    moves.set(id, { start, end, override });
  }
  return moves;
}

/** The overrides that move an occurrence the series actually has: those
 * expansion applies (a skip aside). Readable ones that a change to the
 * series has left behind, and unreadable ones, are left out. */
export function activeOverrides(event: SeriesFields): OccurrenceOverride[] {
  if (!event.recurrence) return [];
  const series = seriesRules(event.recurrence, new Date(event.startTime));
  if (!series) return [];
  return [...usableOverrides(event.occurrenceOverrides)]
    .filter(([id]) => seriesOccursAt(series, id, event.occurrenceOverrides))
    .map(([, move]) => move.override);
}

/** Whether the series occurs at exactly `at` (ms). Asked on every pan
 * frame for each moved occurrence in view, so the answers are remembered
 * alongside the overrides list they were asked for, for as long as the
 * series' rule and start stay the same. The walk starts a period before
 * `at` where the frequency allows (see advancedStart), as expansion's
 * does. */
const occursAtCache = new WeakMap<object, { key: string; known: Map<number, boolean> }>();

export function seriesOccursAt(series: SeriesRule[], at: number, cacheOwner: object | undefined): boolean {
  const { ruleOptions, dtstart, recurrence, fromRule } = series[0]!;
  // The zone is part of the key: dtstart is a wall-clock reading, the same
  // for 09:00 in any zone.
  const key = JSON.stringify([ruleOptions, dtstart.toISOString(), recurrence.tzid ?? null, recurrence.extraTimes]);
  let entry = cacheOwner ? occursAtCache.get(cacheOwner) : undefined;
  if (!entry || entry.key !== key) {
    entry = { key, known: new Map() };
    if (cacheOwner) occursAtCache.set(cacheOwner, entry);
  }
  const cached = entry.known.get(at);
  if (cached !== undefined) return cached;
  const found = at >= fromRule(dtstart).getTime() && atInstant(series, new Date(at)).some((one) => occursAt(one, at));
  entry.known.set(at, found);
  return found;
}

function occursAt(series: SeriesRule, at: number): boolean {
  const { ruleOptions, notBefore, toRule, fromRule } = series;
  let found = false;
  new RRule({ ...ruleOptions, ...advancedStart(series, toRule(new Date(at)), 0) }).all((ruleDate) => {
    if (notBefore && ruleDate < notBefore) return true;
    const time = fromRule(ruleDate).getTime();
    if (time === at) found = true;
    return time < at;
  });
  return found;
}

/** Those of a series' times of day that `instant` can be: more than one
 * when the clocks skip a time and it lands on another. A series with one
 * time isn't asked: it is that one or none. */
export function atInstant(series: SeriesRule[], instant: Date): SeriesRule[] {
  if (series.length === 1) return series;
  const { toRule, fromRule } = series[0]!;
  const wall = toRule(instant).getTime();
  const day = startOfDay(wall);
  const reading = (one: SeriesRule) => day + one.dtstart.getTime() - startOfDay(one.dtstart.getTime());
  return series
    .filter((one) => fromRule(new Date(reading(one))).getTime() === instant.getTime())
    .sort((a, b) => Number(reading(b) === wall) - Number(reading(a) === wall));
}

/** The fields that describe which days a monthly or yearly rule falls
 * on, plus the zone they are read in. */
const CALENDAR_KEYS = ["byDay", "byMonthDay", "byMonth", "bySetPos", "tzid"] as const;

const usableRules = new WeakMap<RecurrenceRule, RecurrenceRule>();

const isPositiveInt = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/** A decrypted rule with only parts that can be used, or undefined when it
 * isn't a rule: the event then shows once. Unknown parts are kept. The same
 * object when nothing had to change. */
export function readableRule(raw: unknown, start: Date): RecurrenceRule | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { freq, interval, count, until } = raw as Partial<Record<keyof RecurrenceRule, unknown>>;
  if (typeof freq !== "string" || !Object.hasOwn(FREQ_MAP, freq)) return undefined;
  if (interval !== undefined && !isPositiveInt(interval)) return undefined;
  if (count !== undefined && !isPositiveInt(count)) return undefined;
  if (until !== undefined && (typeof until !== "string" || Number.isNaN(new Date(until).getTime()))) return undefined;
  // rrule counts in calendar years, and walks from the first one.
  if (start.getUTCFullYear() < 1) return undefined;
  const rule = raw as RecurrenceRule;
  const checked = usableRule(rule);
  const same =
    interval !== undefined &&
    CALENDAR_KEYS.every((key) => (key in checked) === (key in rule)) &&
    checked.extraTimes === rule.extraTimes;
  return same ? rule : { ...checked, interval: interval ?? 1 };
}

/** The rule as it can safely be expanded. Decrypted content is whatever a
 * holder of the edit capability wrote, so its calendar fields are checked
 * here rather than trusted, and the ones that fail are dropped: an
 * unknown zone leaves the rule in UTC, an impossible day leaves the rest.
 * (A rule that can never match would make rrule walk to the year 9999 --
 * seconds, for a daily one.) Other fields are left as they are, as they
 * always were. Extra times are checked one by one: one that can't be used
 * doesn't take the rest with it, and without a zone to read them in none
 * can. Remembered per rule object: this runs on every render. */
function usableRule(recurrence: RecurrenceRule): RecurrenceRule {
  const known = usableRules.get(recurrence);
  if (known) return known;
  const rule: RecurrenceRule = { ...recurrence };
  // Each pass drops the fields that failed; refinements across fields only
  // run once every field parses on its own, so this can take a few.
  for (let pass = 0; pass <= CALENDAR_KEYS.length; pass++) {
    const { freq, byDay, byMonthDay, byMonth, bySetPos, tzid } = rule;
    const check = RecurrenceRuleSchema.safeParse({ freq, interval: 1, byDay, byMonthDay, byMonth, bySetPos, tzid });
    if (check.success) break;
    const failing = new Set(check.error.issues.map((issue) => issue.path[0]));
    if (!CALENDAR_KEYS.some((key) => failing.has(key))) break;
    for (const key of CALENDAR_KEYS) if (failing.has(key)) delete rule[key];
    // Without its position, "the third Tuesday" would be every Tuesday.
    if (failing.has("bySetPos")) delete rule.byDay;
  }
  // rrule reads an empty list as every day of the week, not as no choice.
  if (rule.byDay?.length === 0) delete rule.byDay;
  else if (rule.byDay) rule.byDay = [...new Set(rule.byDay)];
  const times = usableExtraTimes(rule);
  if (times) rule.extraTimes = times;
  else delete rule.extraTimes;
  usableRules.set(recurrence, rule);
  return rule;
}

/** The rule's extra times that can be used, each once. The same list when
 * all can. */
function usableExtraTimes(rule: RecurrenceRule): string[] | undefined {
  const raw: unknown = rule.extraTimes;
  if (!Array.isArray(raw) || !rule.tzid || !hasDays(rule.freq)) return undefined;
  const times = new Map<number, string>();
  for (const time of raw) {
    const ms = parseLocalTime(time);
    if (ms !== null && !times.has(ms)) times.set(ms, time);
    if (times.size === MAX_EXTRA_TIMES) break;
  }
  if (times.size === 0) return undefined;
  return times.size === raw.length ? (raw as string[]) : [...times.values()];
}

/** The rule's extra times, those that can be used. */
export function extraTimesOf(rule: RecurrenceRule): string[] {
  return usableRule(rule).extraTimes ?? [];
}

/** Whether a rule repeats by the day or slower, so that a time of day means
 * something to it. */
export function hasDays(freq: RecurrenceRule["freq"]): boolean {
  return freq !== "HOURLY" && freq !== "MINUTELY";
}

/** Whether a rule produces anything at all, remembered per rule and start.
 * Validation rejects the impossible rules a person could pick (February
 * 30th), but not every one: "the sixth Monday" passes and never occurs,
 * and rrule would walk to the year 9999 looking for it on every render.
 * This pays that walk at most once per distinct rule. Only rules with
 * calendar parts are checked; every other rule matches immediately. */
const occursCache = new Map<string, boolean>();
const OCCURS_CACHE_LIMIT = 500;

function everOccurs(options: Partial<ConstructorParameters<typeof RRule>[0]>, dtstart: Date): boolean {
  if (!options?.bymonthday && !options?.bymonth && !options?.bysetpos) return true;
  const key = JSON.stringify([options, dtstart.toISOString()]);
  const cached = occursCache.get(key);
  if (cached !== undefined) return cached;
  // `until` and `count` don't bound rrule's walk (it only checks them
  // against matches), so they are left out: this asks whether the pattern
  // matches ever, which is what decides how long the walk can take.
  const { until: _until, count: _count, ...pattern } = options;
  let occurs = false;
  new RRule({ ...pattern, dtstart }).all(() => {
    occurs = true;
    return false;
  });
  if (occursCache.size >= OCCURS_CACHE_LIMIT) occursCache.clear();
  occursCache.set(key, occurs);
  return occurs;
}

/** The first occurrence that isn't skipped, by the start the series gives
 * it, or null when there is none. */
export function firstOccurrence(event: SeriesFields): Date | null {
  const start = new Date(event.startTime);
  if (!event.recurrence) return start;
  const series = seriesRules(event.recurrence, start);
  if (!series) return null;
  const skipped = new Set((event.skippedOccurrences ?? []).map((iso) => new Date(iso).getTime()));
  const firsts: Date[] = [];
  for (const { ruleOptions, dtstart, notBefore, fromRule } of series) {
    // Ends after at most two more steps than there are skips.
    new RRule({ ...ruleOptions, dtstart }).all((ruleDate) => {
      if (notBefore && ruleDate < notBefore) return true;
      const date = fromRule(ruleDate);
      if (skipped.has(date.getTime())) return true;
      firsts.push(date);
      return false;
    });
  }
  return inOrder(firsts)[0] ?? null;
}

/** When it is next on, or was first if it is over: the start to tell someone
 * about. Null when it is never on. */
export function nextStart(event: SeriesFields, now: Date): Date | null {
  const first = firstOccurrence(event);
  if (!event.recurrence || !first || first >= now) return first;
  // Short windows first: one that repeats every minute has many in a long one.
  for (const days of [1, 8, 62, 9 * 366]) {
    const starts = expandOccurrences(event, now, new Date(now.getTime() + days * 86_400_000)).map((o) => o.start.getTime());
    if (starts.length > 0) return new Date(starts.reduce((a, b) => Math.min(a, b)));
  }
  return first;
}

/** Whether an event is anywhere on the timeline. A series that ends too
 * early, or has every occurrence skipped, isn't. */
export function hasOccurrence(event: SeriesFields): boolean {
  return firstOccurrence(event) !== null;
}

/**
 * Checks the repeat of an event starting at `startTime`. Returns an error
 * message, or null if it happens at least once. A series that never does
 * would be saved and then be nowhere on the timeline.
 */
export function validateRepeat(
  startTime: string,
  recurrence: RecurrenceRule | undefined,
  skippedOccurrences?: string[]
): string | null {
  if (!recurrence) return null;
  if (recurrence.until && new Date(recurrence.until) < new Date(startTime)) {
    return "The repeat can't end before the event starts.";
  }
  if (hasOccurrence({ startTime, recurrence, skippedOccurrences })) return null;
  return hasOccurrence({ startTime, recurrence })
    ? "Every occurrence is skipped. Restore one, or change how the event repeats or when that ends."
    : "With these settings the event never happens. Change how it repeats, or when that ends.";
}

/**
 * What else changes in a series that is moved to `startTime` on the
 * timeline: its rule (movedWithStart, unless `recurrence` gives the rule the
 * move was worked out for), its exceptions
 * (exceptionsFollowingStart), and its end when the series is moved past
 * it. The end then moves just far enough for one occurrence, because with
 * none the event would be gone from the timeline.
 */
export function movedSeries(
  event: SeriesFields,
  startTime: string,
  recurrence = event.recurrence && movedWithStart(event.recurrence, new Date(event.startTime), new Date(startTime))
): Exceptions & Pick<SeriesFields, "recurrence"> {
  if (!recurrence) return {};
  const exceptions = exceptionsFollowingStart(event, startTime, recurrence);
  return { ...exceptions, recurrence: untilFirst({ ...event, ...exceptions, startTime, recurrence }, recurrence) };
}

/** `recurrence`, the rule of the moved `series`, ending later if the series
 * would have no occurrence left: on the day of its first one. */
export function untilFirst(series: SeriesFields, recurrence: RecurrenceRule): RecurrenceRule {
  if (!recurrence.until || hasOccurrence(series)) return recurrence;
  const first = firstOccurrence({ ...series, recurrence: { ...recurrence, until: undefined } });
  if (!first) return recurrence;
  // Through the end of that day, as "Repeat until" saves it.
  const until = new Date(first);
  until.setHours(23, 59, 59, 0);
  return { ...recurrence, until: until.toISOString() };
}

/** Adds an occurrence to a series' skip list, without duplicating it. */
export function withSkippedOccurrence(
  skippedOccurrences: string[] | undefined,
  occurrenceStart: Date
): string[] {
  const iso = occurrenceStart.toISOString();
  const existing = skippedOccurrences ?? [];
  return existing.some((s) => new Date(s).getTime() === occurrenceStart.getTime())
    ? existing
    : [...existing, iso];
}

/** How many occurrences a monthly or yearly series is walked, from its
 * start, to find which month or year a skip or move falls in and which of
 * that period's occurrences it is (see exceptionsFollowingStart):
 * centuries of any pattern the editor offers. Exceptions further out are
 * left where they are. */
export const MAX_CALENDAR_WALK = 10_000;

export const DAY_MS = 86_400_000;

/** The last day a series is moved to. rrule stops after the year 9999, and
 * an interval can be any whole number, so weeks counted with it can lie
 * further out than a date can. */
const LAST_WALL_TIME = Date.UTC(9999, 11, 31);

export type Exceptions = Pick<SeriesFields, "skippedOccurrences" | "occurrenceOverrides">;

/**
 * A series' skips and moves, carried along when its start moves to
 * `startTime`, so a skipped or moved occurrence stays skipped or moved.
 * Returns only the fields that change.
 *
 * A daily or weekly series that gains its time zone (see withLocalTime)
 * takes them along too, whatever else about its rule changes and even when
 * the start stays: its occurrences move by an hour for part of the year.
 *
 * For the rest, `recurrence` is the series' rule after the move. It must be
 * the rule as it was, or one that followed the start (see followStart: "the
 * third Tuesday", moved a day, becomes "the third Wednesday"; and
 * movedWithStart, for chosen weekdays). If the rule was changed in
 * any other way, nothing is changed: which occurrence each exception
 * meant is then a guess.
 *
 * Where each exception goes, all on the rule's own (wall) clock:
 * - A fixed-length repeat with no day filter: moved by as much as the
 *   start. Exact, also across a change of clocks. The same when the chosen
 *   weekdays moved along with the start.
 * - A repeat whose chosen weekdays stayed: moved by the whole weeks the start moved
 *   plus the change in its time of day. The weekdays are the rule's, not
 *   the start's, so moving Monday's start to Tuesday leaves Wednesday's
 *   skip on Wednesday. Every few weeks, by the calendar weeks between the
 *   starts, which decide which weeks it falls in.
 * - Monthly and yearly: to the same occurrence (see Slot) of the
 *   corresponding month or year -- September's third Tuesday to September's third Wednesday,
 *   the 31st of May to the 30th of May. Moving the start into another
 *   month moves them by as many months.
 *
 * A moved occurrence keeps the time of day it was moved to and follows its
 * occurrence by whole days. Exceptions that can't be placed -- not an
 * occurrence of the series, no counterpart in the moved one, or further
 * out than MAX_CALENDAR_WALK -- are left exactly as they are, so the
 * times someone chose aren't lost; unless the moved series has an
 * occurrence there, which they would wrongly start to apply to. Then
 * they are dropped.
 */
export function exceptionsFollowingStart(
  event: SeriesFields,
  startTime: string,
  recurrence: RecurrenceRule | undefined = event.recurrence
): Exceptions {
  if (!event.recurrence || !recurrence) return {};
  if (gainsCalendarZone(event.recurrence, recurrence)) return exceptionsGainingCalendarZone(event, recurrence);
  const zone = zoneOf(event.recurrence);
  if (zone && losesZone(event.recurrence, recurrence) && !Number.isNaN(new Date(startTime).getTime())) {
    // The other way round from gaining one: moved first, on the clock the
    // series still has, as the rule without it is written for the new start.
    const zoned = onClock(recurrence, new Date(startTime), zone) ?? recurrence;
    const moved = exceptionsMovingStart(event, startTime, zoned);
    const next = { ...event, ...moved, startTime, recurrence: zoned };
    return { ...moved, ...exceptionsChangingClock(next, recurrence)?.exceptions };
  }
  const onNewClock = exceptionsChangingClock(event, recurrence);
  if (!onNewClock) return exceptionsMovingStart(event, startTime, recurrence);
  const { rule, exceptions } = onNewClock;
  return {
    ...exceptions,
    ...exceptionsMovingStart({ ...event, ...exceptions, recurrence: rule }, startTime, recurrence),
  };
}

/**
 * What a daily or weekly series becomes when `after` is read on another
 * clock than its own rule: the same rule on that clock, and its skips and
 * moves, each with the occurrence it was for. Null when the clock stays.
 *
 * Without a zone a series keeps its distance to UTC, which is its start's
 * all year, so each occurrence is found by that. The other way round
 * happens when a change that added the zone is undone.
 */
function exceptionsChangingClock(
  event: SeriesFields,
  after: RecurrenceRule
): { rule: RecurrenceRule; exceptions: Exceptions } | null {
  const before = event.recurrence;
  const start = new Date(event.startTime);
  if (!before || !keepsLocalTime(before) || Number.isNaN(start.getTime())) return null;
  const from = zoneOf(before);
  const to = zoneOf(after);
  if ((from === undefined) === (to === undefined)) return null;
  // Hours and minutes count on from the start: nothing to carry along.
  if (to === undefined && !keepsLocalTime(after)) return null;

  const offset = clockOffset(start, from ?? to);
  const carry = (iso: string): string => {
    const time = new Date(iso);
    if (Number.isNaN(time.getTime())) return iso;
    const wall = from ? wallClockAsUtc(time, from) : new Date(time.getTime() + offset);
    return (to ? instantFromWallClock(wall, to) : new Date(wall.getTime() - offset)).toISOString();
  };
  const exceptions: Exceptions = {};
  if (Array.isArray(event.skippedOccurrences) && event.skippedOccurrences.length > 0) {
    exceptions.skippedOccurrences = event.skippedOccurrences.map(carry);
  }
  if (Array.isArray(event.occurrenceOverrides) && event.occurrenceOverrides.length > 0) {
    // They stay at the times they were moved to.
    exceptions.occurrenceOverrides = event.occurrenceOverrides.map((o) =>
      typeof o === "object" && o !== null ? { ...o, occurrence: carry(o.occurrence) } : o
    );
  }
  return { rule: onClock(before, start, to) ?? before, exceptions };
}

/** Whether a monthly or yearly rule gained its zone for its extra times
 * (see withExtraTimes), and nothing else about it was chosen. */
function gainsCalendarZone(before: RecurrenceRule, after: RecurrenceRule): boolean {
  return hasDays(before.freq) && !keepsLocalTime(before) && before.freq === after.freq && before.interval === after.interval &&
    zoneOf(before) === undefined && usableRule(before).extraTimes === undefined && usableRule(after).extraTimes !== undefined;
}

/** The skips and moves of such a series, whose start stays: each with the
 * same occurrence of its month or year. Moves keep the times they have. */
function exceptionsGainingCalendarZone(event: SeriesFields, recurrence: RecurrenceRule): Exceptions {
  const start = new Date(event.startTime);
  const [before, after] = [seriesRule(event.recurrence!, start), seriesRule(recurrence, start)];
  if (!before || !after) return {};
  const { skippedOccurrences: skips = [], occurrenceOverrides: overrides = [] } = event;
  const { place } = placement(before, after, [...skips, ...overrides.map((o) => o.occurrence)], event);
  const carry = (iso: string) => {
    const target = place(iso);
    return target === undefined ? iso : new Date(target).toISOString();
  };
  const exceptions: Exceptions = {};
  if (skips.length > 0) exceptions.skippedOccurrences = skips.map(carry);
  if (overrides.length > 0) exceptions.occurrenceOverrides = overrides.map((o) => ({ ...o, occurrence: carry(o.occurrence) }));
  return exceptions;
}

/** exceptionsFollowingStart for a rule that stays on its clock. */
function exceptionsMovingStart(event: SeriesFields, startTime: string, recurrence: RecurrenceRule): Exceptions {
  const rule = event.recurrence;
  if (!rule) return {};
  const from = new Date(event.startTime);
  const to = new Date(startTime);
  const delta = to.getTime() - from.getTime();
  if (!delta || Number.isNaN(delta)) return {};
  if (!followsStart(rule, from, recurrence, to)) return {};

  const skips = Array.isArray(event.skippedOccurrences) ? event.skippedOccurrences : [];
  const overrides = Array.isArray(event.occurrenceOverrides) ? event.occurrenceOverrides : [];
  if (skips.length === 0 && overrides.length === 0) return {};

  const oldSeries = seriesRule(rule, from);
  const newSeries = seriesRule(recurrence, to);
  if (!oldSeries || !newSeries) return {};
  const ids = [...skips, ...overrides.map((o) => (typeof o === "object" && o !== null ? o.occurrence : ""))];
  const { place, occurs } = placement(oldSeries, newSeries, ids, event);

  // One that can't be placed stays, unless it would now apply to some
  // other occurrence of the moved series.
  const misplaced = (iso: string) => {
    const time = new Date(iso).getTime();
    return !Number.isNaN(time) && occurs(time);
  };
  const changes: Exceptions = {};
  if (skips.length > 0) {
    changes.skippedOccurrences = skips.flatMap((iso) => {
      const target = place(iso);
      if (target === undefined) return misplaced(iso) ? [] : [iso];
      return [new Date(target).toISOString()];
    });
  }
  if (overrides.length > 0) {
    changes.occurrenceOverrides = overrides.flatMap((o) => {
      if (typeof o !== "object" || o === null) return [o];
      const target = place(o.occurrence);
      if (target === undefined) return misplaced(o.occurrence) ? [] : [o];
      return [carriedMove(o, target, oldSeries, newSeries)];
    });
  }
  return changes;
}

/** The move of an occurrence that is now at `target`. */
export function carriedMove(
  move: OccurrenceOverride,
  target: number,
  oldSeries: SeriesRule,
  newSeries: SeriesRule
): OccurrenceOverride {
  // Whole days the occurrence moved, rounded: a series nudged across
  // midnight hasn't moved its occurrences a day.
  const wallMove = newSeries.toRule(new Date(target)).getTime() - oldSeries.toRule(new Date(move.occurrence)).getTime();
  const days = Math.round(wallMove / DAY_MS);
  const moved: OccurrenceOverride = { ...move, occurrence: new Date(target).toISOString() };
  if (days) {
    moved.startTime = shiftWallDays(newSeries, move.startTime, days);
    if (move.endTime !== undefined) moved.endTime = shiftWallDays(newSeries, move.endTime, days);
  }
  return moved;
}

/** Whether `after` is `before` carried from a start at `from` to one at
 * `to`: the same rule, or a monthly/yearly one whose pattern followed the
 * start -- to the same kind ("the third Tuesday" to "the third
 * Wednesday") or one followStart falls back to. Checked by kind rather
 * than against a single followStart so that the editor, which follows the
 * start one edit at a time (its fallbacks depend on the route), agrees; a
 * pattern deliberately changed to another kind is not carried over. */
export function followsStart(before: RecurrenceRule, from: Date, after: RecurrenceRule, to: Date): boolean {
  if (sameRule(before, after)) return true;
  if (sameRule(followStart(before, from, to), after) || sameRule(movedWithStart(before, from, to), after)) return true;
  if (after.freq !== "MONTHLY" && after.freq !== "YEARLY") return false;
  const rest = (rule: RecurrenceRule) => {
    const copy: Partial<RecurrenceRule> = { ...rule };
    for (const key of CALENDAR_KEYS) delete copy[key];
    return JSON.stringify(copy);
  };
  if (rest(before) !== rest(after)) return false;
  const kind = repeatPatterns(before.freq, from, patternZone(before)).find((p) => usesPattern(before, p))?.key;
  if (!kind) return false;
  const next = repeatPatterns(after.freq, to, patternZone(after)).find((p) => usesPattern(after, p))?.key;
  return next !== undefined && [kind, ...FALLBACK[kind]].includes(next);
}

/** `iso` moved by `days` on the series' clock, keeping its time of day.
 * Unreadable times are left as they are. */
function shiftWallDays(series: SeriesRule, iso: string, days: number): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return iso;
  return series.fromRule(new Date(series.toRule(time).getTime() + days * DAY_MS)).toISOString();
}

/** Largest of `values`, without spreading them into arguments (lists
 * come from decrypted content and are unbounded). */
function maxOf(values: Iterable<number>): number {
  let max = -Infinity;
  for (const value of values) if (value > max) max = value;
  return max;
}

/** The ids that are readable and survive the round trip to the series'
 * clock and back, keyed by their reading on that clock. One that doesn't
 * survive (the second pass of a repeated hour) is never an occurrence.
 * Comparing on the rule's clock means only hits need converting back
 * through `Intl`, which costs several times the walk itself. */
function onRuleClock(series: SeriesRule, ids: Iterable<string>): Map<number, number> {
  const byRuleTime = new Map<number, number>();
  for (const iso of ids) {
    const time = new Date(iso).getTime();
    if (Number.isNaN(time)) continue;
    const ruleTime = series.toRule(new Date(time));
    if (series.fromRule(ruleTime).getTime() === time) byRuleTime.set(ruleTime.getTime(), time);
  }
  return byRuleTime;
}

/** Which of a period's occurrences one is: counted from the period's
 * start, except in the series' first period, which its start may cut
 * short; there, counted back from the period's end (-1 = the last). That
 * way the first periods of two series starting on different days still
 * line up ("the 15th" is the last of January's 1st-and-15th either way). */
interface Slot {
  period: number;
  rank: number;
}

/** Walks a monthly/yearly series from its start, handing each occurrence
 * (on the rule's clock) and its slot to `visit`, until `stop` says so or
 * MAX_CALENDAR_WALK occurrences have been seen. The first period is
 * always walked to its end, so its ranks can be counted back. */
function walkSlots(
  series: SeriesRule,
  period: (wall: number) => number,
  stop: (ruleTime: number, period: number) => boolean,
  visit: (ruleDate: Date, slot: Slot) => void
): void {
  let first: Date[] = [];
  let firstPeriod = Number.NaN;
  let current = Number.NaN;
  let rank = 0;
  let walked = 0;
  const flush = () => {
    first.forEach((date, i) => visit(date, { period: firstPeriod, rank: i - first.length }));
    first = [];
  };
  new RRule({ ...series.ruleOptions, dtstart: series.dtstart }).all((ruleDate) => {
    const ruleTime = ruleDate.getTime();
    const p = period(ruleTime);
    if (Number.isNaN(firstPeriod)) firstPeriod = p;
    if (p === firstPeriod) {
      first.push(ruleDate);
      return ++walked < MAX_CALENDAR_WALK;
    }
    flush();
    if (stop(ruleTime, p)) return false;
    rank = p === current ? rank + 1 : 0;
    current = p;
    visit(ruleDate, { period: p, rank });
    return ++walked < MAX_CALENDAR_WALK;
  });
  flush();
}

/** The calendar week a wall-clock reading is in, counted from Monday, as
 * rrule does. 1970-01-01 was a Thursday. */
function weekOf(wall: number): number {
  return Math.floor((Math.floor(wall / DAY_MS) + 3) / 7);
}

/** Whether a daily or weekly series' chosen weekdays moved by as many days
 * as its start, so that every occurrence moved alike. */
function daysMovedAlong(before: SeriesRule, after: SeriesRule): boolean {
  if (!before.recurrence.byDay || !after.recurrence.byDay || !keepsLocalTime(after.recurrence)) return false;
  const moved = Math.floor(after.dtstart.getTime() / DAY_MS) - Math.floor(before.dtstart.getTime() / DAY_MS);
  return shiftedDays(before.recurrence.byDay, moved).join() === inWeekOrder(after.recurrence.byDay).join();
}

/** Where each exception goes (see exceptionsFollowingStart): `place`
 * maps an id to its new instant, or undefined to leave it; `occurs` says
 * whether the new series has an occurrence at an id `place` left. */
export function placement(
  oldSeries: SeriesRule,
  newSeries: SeriesRule,
  ids: string[],
  cacheOwner: object
): { place: (iso: string) => number | undefined; occurs: (time: number) => boolean } {
  const { recurrence } = newSeries;
  const fromWall = oldSeries.dtstart.getTime();
  const toWall = newSeries.dtstart.getTime();
  const leave = { place: () => undefined, occurs: () => false };

  if (recurrence.freq !== "MONTHLY" && recurrence.freq !== "YEARLY") {
    // Calendar filters on a faster rule wouldn't move with the start, but
    // the usable rule never has them (the schema allows them only on
    // monthly and yearly rules); kept as a guard. Nor does a day-filtered
    // rule's phase when it repeats every few days. Both left alone.
    if (recurrence.byMonthDay !== undefined || recurrence.byMonth !== undefined || recurrence.bySetPos !== undefined) {
      return leave;
    }
    let shift = toWall - fromWall;
    const fromWeek = weekOf(fromWall);
    const toWeek = weekOf(toWall);
    if (daysMovedAlong(oldSeries, newSeries)) {
      const place = (iso: string) => {
        const time = new Date(iso).getTime();
        if (Number.isNaN(time)) return undefined;
        const wall = oldSeries.toRule(new Date(time)).getTime();
        let target = wall + shift;
        if (recurrence.freq === "WEEKLY" && recurrence.interval > 1) {
          // A day that crossed into the next week, unlike the start, is in
          // one the series skips. Its occurrence is in the next one it
          // doesn't (or the one before, the other way round).
          const crossed = weekOf(target) - toWeek - (weekOf(wall) - fromWeek);
          target += crossed * (recurrence.interval - 1) * WEEK_MS;
          if (crossed && !(Math.abs(target) < LAST_WALL_TIME)) return undefined;
        }
        return newSeries.fromRule(new Date(target)).getTime();
      };
      return { place, occurs: (time) => seriesOccursAt([newSeries], time, undefined) };
    }
    if (recurrence.byDay?.length) {
      if (recurrence.freq !== "WEEKLY" && recurrence.interval > 1) return leave;
      const fromDay = Math.floor(fromWall / DAY_MS);
      const toDay = Math.floor(toWall / DAY_MS);
      // Whole weeks, plus the change in time of day. Every few weeks, the
      // calendar weeks (from Monday, rrule's default) between the starts,
      // since those decide which weeks the series falls in.
      const weeks = recurrence.interval > 1 ? toWeek - fromWeek : Math.trunc((toDay - fromDay) / 7);
      shift = weeks * 7 * DAY_MS + (toWall - toDay * DAY_MS) - (fromWall - fromDay * DAY_MS);
    }
    // Every readable id is placed, so `occurs` is never asked.
    const place = (iso: string) => {
      const time = new Date(iso).getTime();
      if (Number.isNaN(time)) return undefined;
      return newSeries.fromRule(new Date(oldSeries.toRule(new Date(time)).getTime() + shift)).getTime();
    };
    return { place, occurs: () => false };
  }

  const yearly = recurrence.freq === "YEARLY";
  const period = (wall: number) => {
    const date = new Date(wall);
    return yearly ? date.getUTCFullYear() : date.getUTCFullYear() * 12 + date.getUTCMonth();
  };
  const periodShift = period(toWall) - period(fromWall);
  const old = calendarSlots(oldSeries, ids, period, cacheOwner);

  // The new series' occurrences wanted, by period and rank.
  const wanted = new Set<string>();
  const wantedPeriods: number[] = [];
  for (const { period: p, rank } of old.values()) {
    wanted.add(`${p + periodShift}:${rank}`);
    wantedPeriods.push(p + periodShift);
  }
  // Any id may go unplaced (its period may have no counterpart), so the
  // walk also notes which of them the new series occurs at. It must reach
  // the ones the old series doesn't have; those it has lie in periods no
  // later than their targets unless the start moved earlier.
  const unplaced = onRuleClock(newSeries, ids);
  const lastPeriod = maxOf(wantedPeriods);
  const lastUnplaced = maxOf(
    [...unplaced].filter(([, time]) => periodShift < 0 || !old.has(time)).map(([ruleTime]) => ruleTime)
  );

  // One walk answers both.
  const found = new Map<string, number>();
  const occurring = new Set<number>();
  walkSlots(
    newSeries,
    period,
    (ruleTime, p) => p > lastPeriod && ruleTime > lastUnplaced,
    (ruleDate, slot) => {
      const key = `${slot.period}:${slot.rank}`;
      if (wanted.has(key)) found.set(key, newSeries.fromRule(ruleDate).getTime());
      if (unplaced.has(ruleDate.getTime())) occurring.add(ruleDate.getTime());
    }
  );
  const place = (iso: string) => {
    const slot = old.get(new Date(iso).getTime());
    return slot ? found.get(`${slot.period + periodShift}:${slot.rank}`) : undefined;
  };
  // Past the walk, an id is assumed not to be an occurrence: kept.
  const occurs = (time: number) => occurring.has(newSeries.toRule(new Date(time)).getTime());
  return { place, occurs };
}

/** The slot (see Slot) of each id that is an occurrence of the series
 * within MAX_CALENDAR_WALK. Remembered per event for as long as its rule,
 * start and exceptions stay the same: a drag asks on every frame, for the
 * same saved event. An event has one entry for each of its times of day. */
const calendarSlotsCache = new WeakMap<object, Map<string, Map<number, Slot>>>();

function calendarSlots(
  series: SeriesRule,
  ids: string[],
  period: (wall: number) => number,
  cacheOwner: object
): Map<number, Slot> {
  const key = JSON.stringify([series.ruleOptions, series.dtstart.toISOString(), series.recurrence.tzid ?? null, ids]);
  const known = calendarSlotsCache.get(cacheOwner) ?? new Map<string, Map<number, Slot>>();
  const cached = known.get(key);
  if (cached) return cached;
  const value = new Map<number, Slot>();
  if (known.size > MAX_EXTRA_TIMES) known.clear();
  calendarSlotsCache.set(cacheOwner, known.set(key, value));

  const byRuleTime = onRuleClock(series, ids);
  if (byRuleTime.size === 0) return value;
  const last = maxOf(byRuleTime.keys());
  walkSlots(
    series,
    period,
    (ruleTime) => ruleTime > last,
    (ruleDate, slot) => {
      const id = byRuleTime.get(ruleDate.getTime());
      if (id !== undefined) value.set(id, slot);
    }
  );
  return value;
}

/** The override moving the occurrence the series rule starts at
 * `occurrence`, if any. */
export function findOverride(
  overrides: OccurrenceOverride[] | undefined,
  occurrence: Date
): OccurrenceOverride | undefined {
  return overrides?.find((o) => new Date(o.occurrence).getTime() === occurrence.getTime());
}

/** Moves one occurrence to `times`, replacing any earlier move of it. */
export function withOverride(
  overrides: OccurrenceOverride[] | undefined,
  occurrence: Date,
  times: { startTime: string; endTime?: string }
): OccurrenceOverride[] {
  const override: OccurrenceOverride = { occurrence: occurrence.toISOString(), startTime: times.startTime };
  if (times.endTime !== undefined) override.endTime = times.endTime;
  return [...withoutOverride(overrides, occurrence), override];
}

/** Puts a moved occurrence back where the series has it. */
export function withoutOverride(
  overrides: OccurrenceOverride[] | undefined,
  occurrence: Date
): OccurrenceOverride[] {
  return (overrides ?? []).filter((o) => new Date(o.occurrence).getTime() !== occurrence.getTime());
}

/** Restores a previously skipped occurrence. */
export function withoutSkippedOccurrence(
  skippedOccurrences: string[] | undefined,
  occurrenceStart: Date
): string[] {
  return (skippedOccurrences ?? []).filter(
    (s) => new Date(s).getTime() !== occurrenceStart.getTime()
  );
}

/** Milliseconds in one repetition, for frequencies of fixed length.
 * Months and years vary (see advancedMonths). */
const FIXED_PERIOD_MS: Partial<Record<RecurrenceRule["freq"], number>> = {
  MINUTELY: 60_000,
  HOURLY: 3_600_000,
  DAILY: DAY_MS,
  WEEKLY: 7 * DAY_MS,
};

/** Length of one repetition (interval included), for frequencies of fixed
 * length; undefined for months and years. */
function fixedPeriodMs(recurrence: RecurrenceRule): number | undefined {
  const period = FIXED_PERIOD_MS[recurrence.freq];
  return period === undefined ? undefined : period * Math.max(1, recurrence.interval);
}

/**
 * Moves a series' start forward, by a whole number of repetitions, to just
 * before the requested window -- or before `lookbackMs` ahead of it, so an
 * occurrence still in progress at the window's start is produced too. The
 * look-back is capped at IN_PROGRESS_LOOKBACK_PERIODS repetitions.
 *
 * Advancing by whole periods preserves the phase of the series, so the
 * occurrences generated are exactly those the original rule would have
 * produced -- it just skips the ones nobody asked for. A weekly rule with
 * BYDAY keeps its weekday pattern for the same reason.
 *
 * Months and years vary in length, so they are counted on the calendar (see
 * advancedMonths).
 *
 * A `count` limits the series as a whole, so then the start moves by whole
 * cycles (see Cycle) and the count drops by what they contained.
 */
function advancedStart(
  series: SeriesRule,
  rangeStart: Date,
  lookbackMs: number
): Partial<ConstructorParameters<typeof RRule>[0]> {
  const { dtstart, recurrence, cycle } = series;
  const { count } = recurrence;
  const unchanged = { dtstart, count };
  const periodMs = fixedPeriodMs(recurrence);
  if (periodMs === undefined) return advancedMonths(series, rangeStart.getTime(), lookbackMs);
  if (!cycle) return unchanged;

  const from = rangeStart.getTime() - Math.min(lookbackMs, IN_PROGRESS_LOOKBACK_PERIODS * periodMs);
  const behindBy = from - dtstart.getTime();
  if (behindBy <= 0) return unchanged;

  // Step back one period so an occurrence straddling the window edge is
  // still produced.
  const stepMs = count === undefined ? periodMs : cycle.ms;
  const steps = Math.max(0, Math.floor(behindBy / stepMs) - 1);
  if (count === undefined) return { dtstart: new Date(dtstart.getTime() + steps * stepMs) };
  // Always leave one occurrence: rrule reads a count of 0 as no limit. A
  // series that ended long ago then ends within its last cycle.
  const passed = Math.min(steps, Math.floor((count - 1) / cycle.occurrences));
  return {
    dtstart: new Date(dtstart.getTime() + passed * stepMs),
    count: count - passed * cycle.occurrences,
  };
}

/** advancedStart for months and years: the rule from the first day of a
 * later month or year that the series falls in, before the window. The date that
 * a plain rule takes from its start is then given in words, as rrule itself
 * fills it in. */
function advancedMonths(series: SeriesRule, rangeStart: number, lookbackMs: number): Partial<ConstructorParameters<typeof RRule>[0]> {
  const { dtstart, recurrence, ruleOptions } = series;
  const end = recurrence.count === undefined ? (ruleOptions?.until ?? undefined) : lastCounted(series);
  // The last one of a series that has ended can go on for long after.
  const latest = end && lookbackMs > 0 ? Math.min(rangeStart, end.getTime()) : rangeStart;
  const until = new Date(latest - lookbackMs);
  const step = Math.max(1, recurrence.interval) * (recurrence.freq === "YEARLY" ? 12 : 1);
  const month = dtstart.getUTCMonth();
  const passed = (until.getUTCFullYear() - dtstart.getUTCFullYear()) * 12 + until.getUTCMonth() - month;
  // One more back, as above.
  const steps = Math.floor(passed / step) - 1;
  if (!(steps > 0)) return { dtstart };
  const start = new Date(startOfMonth(dtstart, recurrence.freq === "YEARLY" ? -month : 0));
  start.setUTCMonth(start.getUTCMonth() + steps * step);
  const advanced = { dtstart: start, ...(recurrence.count !== undefined && { count: undefined, until: end }) };
  if (ruleOptions?.bymonthday || ruleOptions?.byweekday) return advanced;
  return {
    ...advanced,
    bymonthday: dtstart.getUTCDate(),
    ...(recurrence.freq === "YEARLY" && !ruleOptions?.bymonth ? { bymonth: month + 1 } : {}),
  };
}

/** The first of a month, `months` from the one `date` is in, at the same
 * time of day. */
function startOfMonth(date: Date, months: number): number {
  const first = new Date(date);
  first.setUTCDate(1);
  first.setUTCMonth(first.getUTCMonth() + months);
  return first.getTime();
}

/** The last day of each count, in ms, or null without one. */
const lastCountedDays = new Map<string, number | null>();
const LAST_COUNTED_LIMIT = 500;
/** Something this rare is still being counted after the year 3000. */
const LAST_COUNTED_TIME = Date.UTC(3000, 0);

/** Where a monthly or yearly series ends that has a `count`, on the rule's
 * clock: with that as its end, it can start anywhere. Counting takes a walk
 * from its start, so the day is remembered. It is the same whatever the time
 * of day. A count above MAX_CALENDAR_WALK, which the app never writes, is
 * read as no limit, and so is one that ends after the year 3000. */
function lastCounted({ ruleOptions, dtstart, recurrence }: SeriesRule): Date | undefined {
  const { until, ...options } = ruleOptions ?? {};
  const end = until ?? undefined;
  if (recurrence.count! > MAX_CALENDAR_WALK) return end;
  const startDay = Math.floor(dtstart.getTime() / DAY_MS) * DAY_MS;
  const key = JSON.stringify([options, startDay]);
  let day = lastCountedDays.get(key);
  if (day === undefined) {
    let last = Infinity;
    new RRule({ ...options, dtstart: new Date(startDay) }).all((date) => {
      last = date.getTime();
      return last < LAST_COUNTED_TIME;
    });
    day = last < LAST_COUNTED_TIME ? last : null;
    if (lastCountedDays.size >= LAST_COUNTED_LIMIT) lastCountedDays.clear();
    lastCountedDays.set(key, day);
  }
  if (day === null) return end;
  const last = new Date(day + dtstart.getTime() - startDay);
  return end && end < last ? end : last;
}

/**
 * The span after which a rule of fixed length repeats exactly, and how many
 * occurrences it holds. "Every 36 hours, on Mondays" repeats every three
 * weeks. None at all means the rule never matches ("every 7 days from a
 * Tuesday, on Mondays").
 */
interface Cycle {
  ms: number;
  occurrences: number;
}

const WEEK_MS = 7 * DAY_MS;
const cycles = new Map<string, Cycle>();
const CYCLES_LIMIT = 500;

function cycleOf(recurrence: RecurrenceRule, start: Date): Cycle | null {
  const periodMs = fixedPeriodMs(recurrence);
  if (periodMs === undefined) return null;
  const days = new Set(recurrence.byDay ?? []);
  if (days.size === 0) return { ms: periodMs, occurrences: 1 };
  if (recurrence.freq === "WEEKLY") return { ms: periodMs, occurrences: days.size };

  // Only where in the week the start falls matters. 1970 began on a Thursday.
  const offset = (((start.getTime() + 4 * DAY_MS) % WEEK_MS) + WEEK_MS) % WEEK_MS;
  const stride = periodMs % WEEK_MS;
  const key = `${periodMs}:${offset}:${[...days].join()}`;
  const known = cycles.get(key);
  if (known) return known;
  let occurrences = 0;
  let steps = 0;
  let at = offset;
  do {
    if (days.has(WEEKDAYS_FROM_SUNDAY[Math.floor(at / DAY_MS)]!)) occurrences++;
    at = (at + stride) % WEEK_MS;
    steps++;
  } while (at !== offset);
  const cycle = { ms: steps * periodMs, occurrences };
  if (cycles.size >= CYCLES_LIMIT) cycles.clear();
  cycles.set(key, cycle);
  return cycle;
}

interface InProgress {
  latest: Date | null;
  latestSkipped: Date | null;
}

/** How far before the window a monthly or yearly occurrence that is still in
 * progress is looked for at first, besides the period before that. */
const FIRST_LOOKBACK_MS = 366 * DAY_MS;

/**
 * Runs `collect` for each look-back it takes to find what is in progress at
 * the window's start, and returns its last answer. Only the latest is shown,
 * so a long item doesn't need all that began within its length. Months and
 * years can have wide gaps ("every 5 months, only in July") or a run of
 * skipped ones, so when there is nothing yet, it looks further. That stays
 * quick: a pattern with wide gaps has few dates. The rest is limited in
 * advancedStart.
 */
function lookingBack<T extends { inProgress: { latest: Date | null } }>(
  { cycle }: SeriesRule,
  durationMs: number,
  collect: (lookbackMs: number) => T
): T {
  if (cycle) return collect(durationMs);
  for (let back = FIRST_LOOKBACK_MS; ; back *= 8) {
    const found = collect(Math.min(back, durationMs));
    if (found.inProgress.latest || back >= durationMs) return found;
  }
}

/** Iterates the rule in chronological order and stops as soon as either the
 * window is exhausted or MAX_OCCURRENCES_PER_EVENT matches are found --
 * unlike RRule.between(), which always fully enumerates before returning,
 * this bounds the actual computation cost, not just the result size. That
 * matters on low-end devices, where enumerating hundreds of thousands of
 * dates synchronously can visibly freeze the UI.
 *
 * Dates before the window are not collected. Of those still in progress
 * at rangeStart (started less than `durationMs` before it), only the
 * latest one taking place and the latest skipped one are remembered, in
 * constant space. */
function collectBounded(
  series: SeriesRule,
  rangeStart: Date,
  rangeEnd: Date,
  durationMs: number,
  /** How far before the window to start the rule (see lookingBack). */
  lookbackMs: number,
  isSkipped: (date: Date) => boolean,
  /** Moved occurrences are left out entirely: they are shown where they
   * were moved to, so they neither appear here nor count as in progress. */
  isMoved: (date: Date) => boolean
): { inProgress: InProgress; inside: Date[] } {
  const { ruleOptions, notBefore, toRule, fromRule } = series;
  const rule = new RRule({
    ...ruleOptions,
    // Start the rule near the window instead of at the series' real
    // beginning. Without this, viewing an hour of a minutely series that
    // began years ago walks every intervening occurrence -- measured at
    // over two minutes for a single expansion.
    ...advancedStart(series, toRule(rangeStart), lookbackMs),
  });
  const inside: Date[] = [];
  const inProgress: InProgress = { latest: null, latestSkipped: null };
  const inProgressFrom = rangeStart.getTime() - durationMs;
  rule.all((ruleDate) => {
    if (notBefore && ruleDate < notBefore) return true;
    const date = fromRule(ruleDate);
    if (date > rangeEnd) return false;
    if (isMoved(date)) return true;
    if (date >= rangeStart) {
      inside.push(date);
    } else if (date.getTime() > inProgressFrom) {
      if (isSkipped(date)) inProgress.latestSkipped = date;
      else inProgress.latest = date;
    }
    return inside.length < MAX_OCCURRENCES_PER_EVENT;
  });
  return { inProgress, inside };
}

export const WEEKDAY_NAMES: Record<Weekday, string> = {
  MO: "Monday",
  TU: "Tuesday",
  WE: "Wednesday",
  TH: "Thursday",
  FR: "Friday",
  SA: "Saturday",
  SU: "Sunday",
};
/** Indexed by `Date#getDay()`. */
const WEEKDAYS_FROM_SUNDAY: Weekday[] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function monthName(month: number): string {
  return MONTH_NAMES[month - 1] ?? String(month);
}

function ordinal(n: number): string {
  if (n === -1) return "last";
  if (n < 0) return `${ordinal(-n)}-to-last`;
  const words = ["first", "second", "third", "fourth", "fifth"];
  const word = words[n - 1];
  if (word) return word;
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The calendar fields a monthly or yearly pattern sets. Choosing a
 * pattern replaces all of them, so none outlive the pattern they were part
 * of. */
const PATTERN_FIELDS = CALENDAR_KEYS;
type PatternFields = Pick<RecurrenceRule, (typeof PATTERN_FIELDS)[number]>;

export type PatternKind = "date" | "nth-weekday" | "last-weekday" | "last-day";

export interface RepeatPattern {
  key: PatternKind;
  label: string;
  fields: PatternFields;
}

/** The zone a rule's patterns are read in: its own, or else this
 * device's. A zone this runtime doesn't know (decrypted content is
 * untrusted) counts as none, as in expansion, rather than throwing. */
export function patternZone(rule: RecurrenceRule | undefined): string {
  return (rule && zoneOf(rule)) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The rule's zone, or undefined when it has none this runtime knows: it
 * is then read in UTC. */
export function zoneOf(rule: RecurrenceRule): string | undefined {
  return rule.tzid && isValidTimeZone(rule.tzid) ? rule.tzid : undefined;
}

/** Whether a rule repeats by the day or week, at a local time. (Months and
 * years do too, but get their zone with their pattern; hours and minutes
 * count on from the start.) */
function keepsLocalTime(rule: RecurrenceRule): boolean {
  return rule.freq === "DAILY" || rule.freq === "WEEKLY";
}

/** How far ahead of UTC the zone's clock is at `instant`, in ms. */
function clockOffset(instant: Date, zone: string | undefined): number {
  return zone ? wallClockAsUtc(instant, zone).getTime() - instant.getTime() : 0;
}

/** From Monday, as rrule's weeks are. */
export const WEEKDAYS_FROM_MONDAY: Weekday[] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
/** The "Weekdays" choice. */
export const WORKDAYS: Weekday[] = ["MO", "TU", "WE", "TH", "FR"];

/** The days in the order of the week, each once. */
function inWeekOrder(days: Iterable<Weekday>): Weekday[] {
  const chosen = new Set(days);
  return WEEKDAYS_FROM_MONDAY.filter((day) => chosen.has(day));
}

/** The weekdays `by` days later. */
function shiftedDays(days: Weekday[], by: number): Weekday[] {
  return inWeekOrder(days.map((day) => WEEKDAYS_FROM_MONDAY[(((WEEKDAYS_FROM_MONDAY.indexOf(day) + by) % 7) + 7) % 7]!));
}

/** The date in `zone` (undefined: UTC), as a number of days. */
function dayOn(instant: Date, zone: string | undefined): number {
  return Math.floor((instant.getTime() + clockOffset(instant, zone)) / DAY_MS);
}

/** The weekday in `zone` (undefined: UTC), or `ahead` days after it. 1970
 * began on a Thursday. */
function weekdayOn(instant: Date, zone: string | undefined, ahead = 0): Weekday {
  return shiftedDays(["TH"], dayOn(instant, zone) + ahead)[0]!;
}

/** The weekdays a weekly rule falls on, from Monday: the chosen ones, or
 * else its start's, in the rule's zone. Empty when neither is known. */
export function weekdaysOf(rule: RecurrenceRule, start: Date | null): Weekday[] {
  const chosen = usableRule(rule).byDay;
  if (chosen) return inWeekOrder(chosen);
  return start && !Number.isNaN(start.getTime()) ? [weekdayOn(start, zoneOf(rule))] : [];
}

/**
 * The times of a weekly series, moved to the next chosen weekday if it
 * doesn't start on one. rrule leaves out a start that doesn't match, so it
 * would otherwise begin later than it says. The time of day and the
 * duration stay.
 *
 * `keepWeeks`: a series every few weeks stays in the weeks it is in now,
 * for one whose start was not chosen again. If those are out of reach (see
 * LAST_WALL_TIME), the times stay as they are.
 */
export function startingOnChosenDay<T extends { startTime: string; endTime?: string }>(
  times: T,
  rule: RecurrenceRule | undefined,
  keepWeeks = false
): T {
  const start = new Date(times.startTime);
  if (rule?.freq !== "WEEKLY" || Number.isNaN(start.getTime())) return times;
  const zone = zoneOf(rule);
  const days = weekdaysOf(rule, start);
  let ahead = 0;
  while (ahead < 6 && !days.includes(weekdayOn(start, zone, ahead))) ahead++;
  if (ahead === 0) return times;
  const wall = start.getTime() + clockOffset(start, zone);
  let target = wall + ahead * DAY_MS;
  if (keepWeeks && weekOf(target) !== weekOf(wall)) target += (rule.interval - 1) * WEEK_MS;
  if (!(target < LAST_WALL_TIME)) return times;
  const next = zone ? instantFromWallClock(new Date(target), zone) : new Date(target);
  const moved = { ...times, startTime: next.toISOString() };
  if (times.endTime !== undefined) {
    const end = new Date(new Date(times.endTime).getTime() + next.getTime() - start.getTime());
    if (Number.isNaN(end.getTime())) return times;
    moved.endTime = end.toISOString();
  }
  return moved;
}

/** startingOnChosenDay for a series whose rule was changed from `before` to
 * `after`, and whose start was not chosen again: as long as it repeats every
 * so many weeks as before, it stays in the weeks it is in. */
export function startingOnNewDays<T extends { startTime: string; endTime?: string }>(
  times: T,
  before: RecurrenceRule | undefined,
  after: RecurrenceRule | undefined
): T {
  return startingOnChosenDay(times, after, before?.freq === "WEEKLY" && before.interval === after?.interval);
}

/**
 * A daily, weekly or faster rule for a series starting at `start`, read in
 * `zone` (undefined: UTC) instead of on its own clock. Its weekdays are
 * renamed where the date differs, so its occurrences stay on the days they
 * fall on: 20:00 on a Friday in New York is a Saturday in UTC.
 *
 * Null when no rule says the same there: every few weeks, on days that end
 * up in different weeks than they were in together.
 */
export function onClock(rule: RecurrenceRule, start: Date, zone: string | undefined): RecurrenceRule | null {
  const next: RecurrenceRule = { ...rule };
  if (zone === undefined) {
    delete next.tzid;
    delete next.extraTimes;
  } else next.tzid = zone;

  const days = usableRule(rule).byDay;
  if (!days?.length) return next;
  const startDay = dayOn(start, zoneOf(rule));
  const shift = dayOn(start, zone) - startDay;
  if (shift === 0) return next;
  const shifted = (weekday: number) => weekday + shift;
  const weekdays = days.map((day) => WEEKDAYS_FROM_MONDAY.indexOf(day));
  if (rule.freq === "WEEKLY" && rule.interval > 1) {
    const changesWeek = (weekday: number) => Math.floor(shifted(weekday) / 7);
    const startWeekday = (((startDay + 3) % 7) + 7) % 7; // 1970-01-01 was a Thursday.
    if (weekdays.some((weekday) => changesWeek(weekday) !== changesWeek(startWeekday))) return null;
  }
  next.byDay = weekdays.map((weekday) => WEEKDAYS_FROM_MONDAY[(shifted(weekday) + 7) % 7]!);
  return next;
}

/** Whether two versions of a series' rule, which starts at `start`, choose
 * the same weekdays. Compared in local days, so that a rule that only
 * gained its time zone (see withLocalTime) counts as the same. */
export function sameWeekdays(a: RecurrenceRule | undefined, b: RecurrenceRule | undefined, start: Date): boolean {
  // Weekly, every rule can be said in local days; every few weeks, not all
  // can (see onClock), and which weeks doesn't matter here.
  const days = (rule: RecurrenceRule | undefined) =>
    rule?.freq === "WEEKLY" ? weekdaysOf(withLocalTime({ ...rule, interval: 1 }, start), null).join() : null;
  return days(a) === days(b);
}

/** Whether two rules say the same, whatever order their fields are in. */
export function sameRule(a: RecurrenceRule, b: RecurrenceRule): boolean {
  const fields = (rule: RecurrenceRule) =>
    JSON.stringify(Object.entries(rule).filter(([, value]) => value !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)));
  return fields(a) === fields(b);
}

/** Whether a daily or weekly rule has a zone before and none after. */
function losesZone(before: RecurrenceRule, after: RecurrenceRule): boolean {
  return keepsLocalTime(before) && keepsLocalTime(after) && zoneOf(before) !== undefined && zoneOf(after) === undefined;
}

/** A daily or weekly rule gaining its time zone, or losing it when that is
 * undone. Undefined is no zone. */
export interface ClockChange {
  from: string | undefined;
  to: string | undefined;
}

/**
 * The change of clock from `before` to `after`, the rules of a series that
 * starts at `from` before and at `to` after, when nothing else about the
 * rule changed (its weekdays may be renamed along with it, see onClock).
 * Null otherwise: the rule was then chosen, not carried along.
 */
export function clockChangeOnly(before: RecurrenceRule, after: RecurrenceRule, from: Date, to: Date): ClockChange | null {
  const change = { from: zoneOf(before), to: zoneOf(after) };
  if (!keepsLocalTime(before) || (change.from === undefined) === (change.to === undefined)) return null;
  // The weekdays without a zone are those of the start without one.
  const expected = onClock(before, change.to ? from : to, change.to);
  return expected && sameRule(expected, after) ? change : null;
}

/** `rule` with a clock change made to another version of it, for a series
 * whose start goes from `from` to `to`. A rule that isn't on the clock the
 * change was made from keeps its own. */
export function withClockChange(rule: RecurrenceRule, change: ClockChange, from: Date, to: Date): RecurrenceRule {
  if (!keepsLocalTime(rule)) return from.getTime() === to.getTime() ? rule : followStart(rule, from, to);
  if (zoneOf(rule) !== change.from) return rule;
  return onClock(rule, change.to ? from : to, change.to) ?? rule;
}

/**
 * A daily or weekly rule that keeps its local time all year: with this
 * device's zone, if it has none. Without a zone it repeats at the same time
 * in UTC, which is an hour off after the clocks change. `start` is the
 * series' start as the rule was written for it.
 *
 * Returns the rule itself when there is nothing to add, which includes
 * hourly and minutely rules, and the rare rule that can't be said in local
 * days (see onClock).
 */
export function withLocalTime(rule: RecurrenceRule, start: Date | null): RecurrenceRule {
  if (!keepsLocalTime(rule) || zoneOf(rule)) return rule;
  const zone = patternZone(undefined);
  // The start only matters for which days chosen weekdays are.
  if (!start || Number.isNaN(start.getTime())) return rule.byDay?.length ? rule : { ...rule, tzid: zone };
  return onClock(rule, start, zone) ?? rule;
}

/**
 * `rule`, of a series starting at `start`, repeating at `times` too
 * (RecurrenceRule.extraTimes; none removes them). They need a time zone, so
 * a rule without one gains this device's. exceptionsFollowingStart then
 * takes the skips and moves along.
 *
 * Null when it can't have any: a rule by the hour or minute, or the rare
 * one that can't be said in local days (see onClock, and a monthly or yearly
 * pattern the editor doesn't offer).
 */
export function withExtraTimes(rule: RecurrenceRule, start: Date, times: string[]): RecurrenceRule | null {
  if (times.length === 0) {
    const next = { ...rule };
    delete next.extraTimes;
    return next;
  }
  if (!hasDays(rule.freq)) return null;
  const zoned = keepsLocalTime(rule) ? withLocalTime(rule, start) : withCalendarZone(rule, start);
  return zoned && zoneOf(zoned) ? { ...zoned, extraTimes: times } : null;
}

/** A monthly or yearly rule with this device's zone, if it has none. Its
 * pattern was read in UTC, and keeps its kind, as in followStart. */
function withCalendarZone(rule: RecurrenceRule, start: Date): RecurrenceRule | null {
  if (zoneOf(rule)) return rule;
  const inUtc = { ...rule, tzid: "UTC" };
  const kind = repeatPatterns(rule.freq, start, "UTC").find((pattern) => usesPattern(inUtc, pattern))?.key;
  if (!kind) return null;
  const options = repeatPatterns(rule.freq, start, patternZone(undefined));
  const next = [kind, ...FALLBACK[kind], "date"].map((key) => options.find((p) => p.key === key)).find(Boolean);
  return next ? withPattern(rule, next.fields) : null;
}

/** `rule` repeating by another unit, for a series starting at `start`.
 * Chosen weekdays belong to the unit they were chosen for: kept, they would
 * silently leave days out of a daily or hourly repeat.
 * Hours and minutes have no zone: on the night clocks go back, an hourly
 * repeat on a wall clock misses an hour. */
export function withUnit(rule: RecurrenceRule, freq: RecurrenceRule["freq"], start: Date | null): RecurrenceRule {
  if (freq === rule.freq) return rule;
  const calendar = (unit: RecurrenceRule["freq"]) => unit === "MONTHLY" || unit === "YEARLY";
  const elapsed = !hasDays(freq);
  // A new monthly/yearly rule starts on the same date (that pattern needs
  // no start to build). Its fields mean nothing to other units, nor theirs
  // to it.
  if (calendar(freq) || calendar(rule.freq)) {
    const next: RecurrenceRule = { ...withPattern(rule, elapsed ? {} : { tzid: patternZone(rule) }), freq };
    if (elapsed) delete next.extraTimes;
    return next;
  }
  const next: RecurrenceRule = { ...rule, freq };
  delete next.byDay;
  if (!elapsed) return withLocalTime(next, start);
  delete next.tzid;
  delete next.extraTimes;
  return next;
}

/**
 * Where a daily or weekly series starts and ends when one of its
 * occurrences is dragged. `next` is the series' own start (and end) moved by
 * as much as the pointer. That isn't always where the series has to start
 * for the `grabbed` occurrence to end up under the pointer: an hour is lost
 * or gained when the clocks change between the two, or when the series gains
 * its time zone by being moved. Returns `next`, corrected for that, with
 * the rule it was corrected for: the start can end up where it was, with
 * only the zone gained.
 */
export function startingUnderPointer<T extends { startTime: string; endTime?: string | null }>(
  event: SeriesFields,
  grabbed: Date,
  next: T
): T & { recurrence?: RecurrenceRule } {
  const rule = event.recurrence;
  if (!rule || !keepsLocalTime(rule)) return next;
  const from = new Date(event.startTime);
  const to = new Date(next.startTime);
  const delta = to.getTime() - from.getTime();
  const zone = zoneOf(movedWithStart(rule, from, to));
  if (!delta || !zone) return next;

  const own = zoneOf(rule);
  const wall = (date: Date) => (own ? wallClockAsUtc(date, own).getTime() : date.getTime());
  // Whole days: a time the clocks skipped is an hour late.
  const days = Math.round((wall(grabbed) - wall(from)) / DAY_MS) * DAY_MS;
  if (days === 0) return next;
  const target = new Date(grabbed.getTime() + delta);
  const start = instantFromWallClock(new Date(wallClockAsUtc(target, zone).getTime() - days), zone);
  // Some times can't be reached: the second pass of a repeated hour, or a
  // start in a skipped one. Then the start moves as it was asked to, so
  // that a key press never leads back to where it came from.
  const lands = instantFromWallClock(new Date(wallClockAsUtc(start, zone).getTime() + days), zone);
  if (lands.getTime() !== target.getTime()) return next;
  const correction = start.getTime() - to.getTime();
  if (correction === 0) return next;
  const corrected = (iso: string) => new Date(new Date(iso).getTime() + correction).toISOString();
  // For the corrected start, which can be on another day.
  const recurrence = start.getTime() === from.getTime() ? withLocalTime(rule, from) : movedWithStart(rule, from, start);
  return {
    ...next,
    startTime: corrected(next.startTime),
    ...(next.endTime ? { endTime: corrected(next.endTime) } : {}),
    ...(recurrence !== rule ? { recurrence } : {}),
  };
}

/**
 * The ways a monthly or yearly series can repeat, derived from its start
 * as read on `timeZone`'s clock: on the same date, on the same weekday of
 * the month ("the third Tuesday"), on the last such weekday when the start
 * is in a month's final week, and on the last day when it is a month's
 * last. Offering choices derived from the start, rather than free-form day
 * and month pickers, keeps the start itself an occurrence of the series.
 *
 * Every pattern carries the zone, so "the first Monday" -- or "day 31" --
 * is read where it was set, for everyone who sees it. (In UTC, an evening
 * start west of Greenwich falls on the next day.)
 */
export function repeatPatterns(freq: RecurrenceRule["freq"], start: Date, timeZone: string): RepeatPattern[] {
  if (freq !== "MONTHLY" && freq !== "YEARLY") return [];
  const yearly = freq === "YEARLY";
  const wall = wallClockAsUtc(start, timeZone);
  const day = wall.getUTCDate();
  const month = wall.getUTCMonth() + 1;
  const daysInMonth = new Date(Date.UTC(wall.getUTCFullYear(), month, 0)).getUTCDate();
  const weekday = WEEKDAYS_FROM_SUNDAY[wall.getUTCDay()] ?? "MO";
  const nth = Math.ceil(day / 7);
  const ofMonth = yearly ? ` of ${monthName(month)}` : "";
  const inMonth: PatternFields = yearly ? { byMonth: [month] } : {};

  const patterns: RepeatPattern[] = [
    {
      key: "date",
      label: yearly
        ? `On ${monthName(month)} ${day}${month === 2 && day === 29 ? " (leap years only)" : ""}`
        : `On day ${day}${day > 28 ? " (skips months without one)" : ""}`,
      fields: { tzid: timeZone },
    },
  ];
  if (nth <= 4) {
    patterns.push({
      key: "nth-weekday",
      label: `On the ${ordinal(nth)} ${WEEKDAY_NAMES[weekday]}${ofMonth}`,
      fields: { ...inMonth, byDay: [weekday], bySetPos: [nth], tzid: timeZone },
    });
  }
  if (day > daysInMonth - 7) {
    patterns.push({
      key: "last-weekday",
      label: `On the last ${WEEKDAY_NAMES[weekday]}${ofMonth}`,
      fields: { ...inMonth, byDay: [weekday], bySetPos: [-1], tzid: timeZone },
    });
  }
  // Yearly, the last day of any month but February is a fixed date, the
  // same as the plain pattern.
  if (day === daysInMonth && (!yearly || month === 2)) {
    patterns.push({
      key: "last-day",
      label: `On the last day${ofMonth}`,
      fields: { ...inMonth, byMonthDay: [-1], tzid: timeZone },
    });
  }
  return patterns;
}

/** Whether `rule` uses exactly `pattern`'s calendar fields. */
export function usesPattern(rule: RecurrenceRule, pattern: RepeatPattern): boolean {
  return PATTERN_FIELDS.every(
    (field) => JSON.stringify(rule[field]) === JSON.stringify(pattern.fields[field])
  );
}

/** `rule` with its calendar fields replaced by `pattern`'s. */
export function withPattern(rule: RecurrenceRule, fields: PatternFields): RecurrenceRule {
  const next: RecurrenceRule = { ...rule };
  for (const field of PATTERN_FIELDS) delete next[field];
  return { ...next, ...fields };
}

/** What a kind of pattern becomes on a date that doesn't offer it. */
const FALLBACK: Record<PatternKind, PatternKind[]> = {
  date: [],
  "nth-weekday": ["last-weekday"],
  "last-weekday": ["nth-weekday"],
  "last-day": [],
};

/**
 * A rule, carried over to a series that now starts at `to` instead of
 * `from`. A daily or weekly one gains this device's time zone if it has
 * none (see withLocalTime). A weekly one on just its start's day follows it:
 * "every Friday", moved a day, becomes "every Saturday". Several chosen
 * days stay as they are; see movedWithStart for moving those too.
 *
 * Of a monthly or yearly one, the kind of pattern is kept: "the third Tuesday",
 * moved to a Wednesday, becomes "the third Wednesday", so the start stays
 * an occurrence of its own series (rrule doesn't produce a start that
 * doesn't match, so it would otherwise vanish). A kind the new date
 * doesn't offer becomes the nearest one that it does: the fifth Tuesday is
 * the last one; the last day, moved to the 12th, is the 12th.
 *
 * Returns the rule itself when nothing changes, including for rules that
 * match none of the offered patterns (written elsewhere): those are kept
 * as they are rather than guessed at.
 */
export function followStart(rule: RecurrenceRule, from: Date, to: Date): RecurrenceRule {
  if (rule.freq !== "MONTHLY" && rule.freq !== "YEARLY") {
    if (from.getTime() === to.getTime()) return rule;
    const local = withLocalTime(rule, from);
    const days = rule.freq === "WEEKLY" ? usableRule(local).byDay : undefined;
    return days?.length === 1 && days[0] === weekdayOn(from, zoneOf(local)) ? withDaysMoved(local, from, to) : local;
  }
  const zone = patternZone(rule);
  const kind = repeatPatterns(rule.freq, from, zone).find((pattern) => usesPattern(rule, pattern))?.key;
  if (!kind) return rule;
  const options = repeatPatterns(rule.freq, to, zone);
  const next =
    [kind, ...FALLBACK[kind], "date"].map((key) => options.find((p) => p.key === key)).find(Boolean) ??
    options[0];
  return next && !usesPattern(rule, next) ? withPattern(rule, next.fields) : rule;
}

/** `rule` with its weekdays moved by as many days as from `from` to `to`.
 * The rule itself when they stay the same. */
function withDaysMoved(rule: RecurrenceRule, from: Date, to: Date): RecurrenceRule {
  const days = usableRule(rule).byDay;
  if (!days) return rule;
  const zone = zoneOf(rule);
  const byDay = shiftedDays(days, dayOn(to, zone) - dayOn(from, zone));
  return byDay.join() === inWeekOrder(days).join() ? rule : { ...rule, byDay };
}

/**
 * The rule of a series that is moved as a whole, on the timeline: every
 * occurrence moves as far as the one that was picked up, so chosen weekdays
 * move too. "Tuesday and Thursday", moved a day later, becomes "Wednesday
 * and Friday". Otherwise as followStart.
 *
 * Every few weeks, a day that ends up in another week than the start falls
 * in the series' own weeks instead: a rule can't say "this week's Saturday
 * and next week's Monday, every two weeks".
 */
export function movedWithStart(rule: RecurrenceRule, from: Date, to: Date): RecurrenceRule {
  if (!keepsLocalTime(rule) || from.getTime() === to.getTime()) return followStart(rule, from, to);
  return withDaysMoved(withLocalTime(rule, from), from, to);
}

/** The calendar part of a monthly/yearly summary: "on the third Tuesday",
 * "on the last day of March". Empty when there is none. */
function describeCalendarPattern(recurrence: RecurrenceRule): string {
  const { byDay, byMonthDay, byMonth, bySetPos } = recurrence;
  const parts: string[] = [];
  const days = byDay?.map((d) => WEEKDAY_NAMES[d]) ?? [];
  if (bySetPos && byDay && !byMonthDay) {
    parts.push(`on the ${list(bySetPos.map(ordinal))} ${list(days)}`);
  } else {
    if (byMonthDay) {
      const named = byMonthDay.map((d) => (d === -1 ? "the last day" : d < 0 ? `the ${ordinal(d)} day` : `day ${d}`));
      parts.push(`on ${list(named)}`);
    }
    if (days.length > 0) parts.push(`${byMonthDay ? "if a" : "on"} ${list(days)}`);
    if (bySetPos) parts.push(`(${list(bySetPos.map(ordinal))} match)`);
  }
  if (byMonth) parts.push(`${parts.length > 0 ? "of" : "in"} ${list(byMonth.map(monthName))}`);
  return parts.join(" ");
}

/** The chosen weekdays, in words: "weekday", "Tuesday and Thursday". */
function describeDays(days: Weekday[]): { names: string; areWeekdays: boolean } {
  const areWeekdays = days.join() === WORKDAYS.join();
  return { names: areWeekdays ? "weekday" : list(days.map((day) => WEEKDAY_NAMES[day])), areWeekdays };
}

/** At which times of day a series with several repeats, in order: "at 7:30 AM
 * and 9:15 PM". Names their time zone when this device is in another. */
function describeTimes(rule: RecurrenceRule, start: Date): string {
  const extra = extraTimesOf(rule);
  const own = clockOffset(start, zoneOf(rule)) + start.getTime();
  const all = new Set([own - startOfDay(own), ...extra.map((time) => parseLocalTime(time)!)]);
  if (all.size < 2 || Number.isNaN(own)) return "";
  const names = [...all].sort((a, b) => a - b).map(timeOfDayText);
  const zone = otherZone(rule);
  return ` at ${list([...new Set(names)])}${zone ? ` (${zone} time)` : ""}`;
}

/** A time of day in ms since midnight, as this device writes times. */
export function timeOfDayText(ms: number): string {
  return new Intl.DateTimeFormat(undefined, { timeStyle: "short", timeZone: "UTC" }).format(new Date(ms));
}

/** The name of the rule's time zone, if this device is in another one. */
export function otherZone(rule: RecurrenceRule): string | null {
  const zone = patternZone(rule);
  return zone === patternZone(undefined) ? null : zone.replaceAll("_", " ");
}

/** Short human-readable summary of a recurrence rule, for display. With
 * the series' `start`, a weekly one without chosen days names its day, and
 * one with several times of day names those. */
export function describeRecurrence(rule: RecurrenceRule, start?: Date): string {
  // Older rules hold their days in UTC.
  const recurrence = start ? withLocalTime(rule, start) : rule;
  const { freq, interval } = recurrence;
  const unit: Record<RecurrenceRule["freq"], string> = {
    MINUTELY: "minute",
    HOURLY: "hour",
    DAILY: "day",
    WEEKLY: "week",
    MONTHLY: "month",
    YEARLY: "year",
  };
  const every = interval === 1 ? `every ${unit[freq]}` : `every ${interval} ${unit[freq]}s`;
  let described = every;
  if (freq === "MONTHLY" || freq === "YEARLY") {
    const pattern = describeCalendarPattern(recurrence);
    if (pattern) described = `${every} ${pattern}`;
  } else {
    const chosen = usableRule(recurrence).byDay;
    const days = freq === "WEEKLY" ? weekdaysOf(recurrence, start ?? null) : chosen ? inWeekOrder(chosen) : [];
    const { names, areWeekdays } = describeDays(days);
    if (days.length > 0) {
      // Every day or week, the days say it all.
      if (interval === 1 && (freq === "DAILY" || freq === "WEEKLY")) {
        described = days.length === 7 ? "every day" : `every ${names}`;
      } else {
        described = `${every}${freq === "WEEKLY" ? "" : ", only"} on ${areWeekdays ? "weekdays" : names}`;
      }
    }
  }
  if (start) described += describeTimes(recurrence, start);
  return recurrence.until
    ? `Repeats ${described} until ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(recurrence.until))}`
    : `Repeats ${described}`;
}
