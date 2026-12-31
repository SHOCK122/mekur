import { describe, expect, it } from "vitest";
import { RRule } from "rrule";
import { RecurrenceRuleSchema, type RecurrenceRule } from "@schedule-app/shared";
import { expandOccurrences } from "../src/lib/recurrence.js";

/**
 * Compares expandOccurrences with plain rrule, run from the series' real
 * start, without the shortcuts (advancedStart) that make expansion fast.
 * A rule with a zone is given wall-clock times, as rrule only knows UTC.
 *
 * Where rrule and expansion differ on purpose, RFC 5545 decides:
 * - A local time the clocks skip. rrule doesn't know about clocks and says
 *   02:30. The RFC contradicts itself: leave it out (3.3.10), or read it an
 *   hour on (3.3.5). Expansion does the latter, and so does `instantOf`.
 * - A window's limits, which are ours: at most 500 occurrences, and of
 *   those in progress at its start only the latest.
 */

/** mulberry32: the same rules on every run. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const PERIOD = { MINUTELY: MINUTE, HOURLY: 3_600_000, DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 30 * DAY, YEARLY: 365 * DAY };
const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
/** Both hemispheres, a half-hour change, and none. */
const ZONES = ["America/New_York", "Europe/London", "Australia/Lord_Howe", "Asia/Kolkata", undefined];

const wallOf = (date: Date, zone: string) => {
  const { offsetNanoseconds } = Temporal.Instant.fromEpochMilliseconds(date.getTime()).toZonedDateTimeISO(zone);
  return new Date(date.getTime() + offsetNanoseconds / 1e6);
};
const instantOf = (wall: Date, zone: string) =>
  new Date(Temporal.PlainDateTime.from(wall.toISOString().slice(0, -1)).toZonedDateTime(zone).epochMilliseconds);

describe("expandOccurrences compared with plain rrule", () => {
  const next = random(96);
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)]!;
  const some = <T>(items: readonly T[]): T[] => {
    const chosen = items.filter(() => next() < 0.4);
    return chosen.length > 0 ? chosen : [pick(items)];
  };

  const clock = (minutes: number) => new Date(minutes * MINUTE).toISOString().slice(11, 16);

  function randomCase() {
    const freq = pick(["MINUTELY", "HOURLY", "DAILY", "DAILY", "WEEKLY", "WEEKLY", "MONTHLY", "YEARLY"] as const);
    const rule: RecurrenceRule = { freq, interval: int(1, 4) };
    const zone = pick(ZONES);
    if (zone) rule.tzid = zone;
    if (freq === "MONTHLY" || freq === "YEARLY") {
      const kind = int(0, 3);
      if (kind === 1) Object.assign(rule, { byDay: [pick(WEEKDAYS)], bySetPos: [pick([1, 2, 3, 4, -1])] });
      if (kind === 2) rule.byMonthDay = [pick([1, 15, 28, 31, -1])];
      if (kind > 0 && freq === "YEARLY") rule.byMonth = [pick([1, 3, 7, 10])];
    } else if (next() < 0.5) {
      rule.byDay = some(WEEKDAYS);
    }
    const period = PERIOD[freq] * rule.interval;
    // In the weeks before a change of clocks, at any time of day.
    const start = new Date(pick([Date.UTC(2027, 2, 1), Date.UTC(2027, 9, 20)]) + int(0, 14 * 24 * 60) * MINUTE);
    const from = new Date(start.getTime() + int(-5, pick([40, 90])) * period + int(0, 1440) * MINUTE);
    const to = new Date(from.getTime() + int(1, 20) * period);
    if (next() < 0.25) rule.count = int(1, 40);
    else if (next() < 0.3) rule.until = new Date(start.getTime() + int(0, 40) * period).toISOString();
    // Up to eleven more times of day, for half of the rules that can have
    // them. The hour that clocks skip or repeat is a likely one.
    if (zone && freq !== "MINUTELY" && freq !== "HOURLY" && next() < 0.5) {
      const own = wallOf(start, zone).toISOString().slice(11, 16);
      const times = Array.from({ length: int(1, 11) }, () => clock(next() < 0.3 ? int(4, 14) * 15 : int(0, 1439)));
      rule.extraTimes = [...new Set(times)].filter((time) => time !== own);
    }
    const durationMs = pick([0, 30 * MINUTE, period / 2, period * 3]);
    return { rule, start, from, to, durationMs };
  }

  /** Months and years of any kind, from starts that not every one has. */
  function randomCalendarCase(): ReturnType<typeof randomCase> {
    const freq = pick(["MONTHLY", "YEARLY"] as const);
    const rule: RecurrenceRule = { freq, interval: int(1, 5) };
    const zone = pick(ZONES);
    if (zone) rule.tzid = zone;
    const kind = int(0, 4);
    if (kind === 1 || kind === 2) rule.byDay = some(WEEKDAYS);
    if (kind === 2 || kind === 3) rule.byMonthDay = some([1, 2, 13, 28, 29, 30, 31, -1, -2, -30]);
    if (kind === 4) Object.assign(rule, { byDay: some(WEEKDAYS), bySetPos: [pick([1, 2, 3, -1, -2])] });
    if (next() < 0.4) rule.byMonth = some([1, 2, 3, 7, 10, 12]);
    // Expansion leaves out days that never come, such as 30 February.
    if (!RecurrenceRuleSchema.safeParse(rule).success) return randomCalendarCase();
    const period = PERIOD[freq] * rule.interval;
    const start = new Date(Date.UTC(int(1999, 2004), int(0, 11), pick([1, 15, 28, 29, 30, 31]), int(0, 23), 30));
    const from = new Date(start.getTime() + int(-2, 60) * period + int(0, 31) * DAY);
    const to = new Date(from.getTime() + int(0, 6) * period + DAY);
    if (next() < 0.5) rule.count = int(1, 90);
    if (next() < 0.3) rule.until = new Date(start.getTime() + int(0, 60) * period).toISOString();
    return { rule, start, from, to, durationMs: pick([0, 30 * MINUTE, period * 2, period * 30]) };
  }

  /** How many occurrences there were to compare. */
  function compare({ rule, start, from, to, durationMs }: ReturnType<typeof randomCase>, i: number): number {
    const { tzid: zone } = rule;
    const toRule = (d: Date) => (zone ? wallOf(d, zone) : d);
    // One rule for each time of day, each listed in full, then put
    // together. None before the start.
    const reached: number[] = [];
    const starts = [toRule(start), ...(rule.extraTimes ?? []).map((time) => new Date(`${toRule(start).toISOString().slice(0, 10)}T${time}Z`))];
    for (const dtstart of starts) new RRule({
      dtstart,
      freq: RRule[rule.freq],
      interval: rule.interval,
      byweekday: rule.byDay?.map((d) => RRule[d]),
      bymonthday: rule.byMonthDay,
      bymonth: rule.byMonth,
      bysetpos: rule.bySetPos,
      count: rule.count,
      until: rule.until ? toRule(new Date(rule.until)) : undefined,
    }).all((ruleDate) => {
      const date = zone ? instantOf(ruleDate, zone) : ruleDate;
      if (date <= to && ruleDate >= starts[0]!) reached.push(date.getTime());
      return date <= to;
    });
    // Two times that are the same moment are one occurrence.
    const instants = rule.extraTimes?.length ? [...new Set(reached)].sort((a, b) => a - b) : reached;
    const reference = instants.map((ms) => new Date(ms));
    const inside = reference.filter((d) => d >= from);
    const inProgress = reference.filter((d) => d < from && d.getTime() + durationMs > from.getTime()).slice(-1);
    const expected = [...inProgress, ...inside].slice(0, 500).map((d) => d.toISOString());

    const event = {
      startTime: start.toISOString(),
      endTime: durationMs ? new Date(start.getTime() + durationMs).toISOString() : undefined,
      recurrence: rule,
    };
    const actual = expandOccurrences(event, from, to).map((o) => o.start.toISOString());
    expect(actual, JSON.stringify({ i, ...event, from, to })).toEqual(expected);
    return expected.length;
  }

  it("gives the same occurrences for many random rules", { timeout: 30_000 }, () => {
    let occurrences = 0;
    let severalTimes = 0;
    for (let i = 0; i < 1500; i++) {
      const random = randomCase();
      occurrences += compare(random, i);
      if (random.rule.extraTimes?.length) severalTimes++;
    }
    // The rules do occur.
    expect(occurrences).toBeGreaterThan(5000);
    expect(severalTimes).toBeGreaterThan(300);
  });

  it("gives the same occurrences for many monthly and yearly rules", () => {
    let occurrences = 0;
    for (let i = 0; i < 150; i++) occurrences += compare(randomCalendarCase(), i);
    expect(occurrences).toBeGreaterThan(1000);
  });
});
