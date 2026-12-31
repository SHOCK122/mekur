import type { GridLevelId, GridLevelLines, GridView } from "./timelineGrid.js";

/**
 * Labels on the gridlines: what they say, which fit, and how strongly each
 * is drawn. Pure apart from `Intl`; TimelineLabels.tsx draws them.
 */

// ---------------------------------------------------------------------------
// Strength
// ---------------------------------------------------------------------------

/** Text is hidden while its line is weaker than this. */
export const TEXT_FROM = 0.85;
/** From here on text is easy to read. */
export const TEXT_READABLE_FROM = 0.9;
/** The strengths the curve runs between, over that range. */
const FAINTEST_TEXT = 0.01;
export const READABLE_TEXT = 0.95;

/** A label's strength from its line's: hidden, then an S-curve up to
 * readable, then a straight line to full strength. */
export function labelCurve(line: number): number {
  if (line < TEXT_FROM) return 0;
  if (line >= TEXT_READABLE_FROM) {
    return READABLE_TEXT + ((1 - READABLE_TEXT) * (Math.min(1, line) - TEXT_READABLE_FROM)) / (1 - TEXT_READABLE_FROM);
  }
  const t = (line - TEXT_FROM) / (TEXT_READABLE_FROM - TEXT_FROM);
  return FAINTEST_TEXT + (READABLE_TEXT - FAINTEST_TEXT) * t * t * (3 - 2 * t);
}

/** Whether a label with this line would rest half-faded on the curve. */
export function isHalfFaded(line: number): boolean {
  return line >= TEXT_FROM && line < TEXT_READABLE_FROM;
}

/** Where a label that was half-faded has got to since the zoom stopped. */
export interface Settled {
  id: string;
  /** Its line's strength when the zoom stopped. */
  line: number;
  text: number;
}

/**
 * The curve, but passing through a settled label instead of jumping back:
 * from where the text is, it reaches hidden or readable at the same line
 * strength as the curve does.
 */
export function settledCurve(line: number, settled: Settled | null): number {
  const curve = labelCurve(line);
  if (!settled || !isHalfFaded(line)) return curve;
  if (line === settled.line) return settled.text;
  const at = labelCurve(settled.line);
  if (line <= settled.line) return (settled.text * curve) / at;
  return settled.text + ((READABLE_TEXT - settled.text) * (curve - at)) / (READABLE_TEXT - at);
}

/** With reduced motion there is no fade. */
export function labelWithoutFade(line: number): number {
  return line >= TEXT_READABLE_FROM ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export interface LabelTexts {
  time(ms: number): string;
  /** "Mon 28", in the locale's own order. */
  day(ms: number): string;
  /** The same with its month, for the first of a month. */
  dayAndMonth(ms: number): string;
  month(ms: number): string;
  year(ms: number): string;
  monthAndYear(ms: number): string;
  date(ms: number): string;
  fullDate(ms: number): string;
  weekday(ms: number): string;
  dayOfMonth(ms: number): string;
  fullMonth(ms: number): string;
}

/** Texts in the browser's locale, or in `locale` for tests. The calendar is
 * fixed, because the lines are at the starts of its months and years. */
export function labelTexts(timeZone: string, locale?: string): LabelTexts {
  const format = (options: Intl.DateTimeFormatOptions) => {
    const formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone, calendar: "gregory" });
    return (ms: number) => formatter.format(ms);
  };
  return {
    time: format({ hour: "numeric", minute: "2-digit" }),
    day: format({ weekday: "short", day: "numeric" }),
    dayAndMonth: format({ weekday: "short", day: "numeric", month: "short" }),
    month: format({ month: "short" }),
    year: format({ year: "numeric" }),
    monthAndYear: format({ month: "short", year: "numeric" }),
    date: format({ weekday: "short", day: "numeric", month: "short", year: "numeric" }),
    fullDate: format({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
    weekday: format({ weekday: "short" }),
    dayOfMonth: format({ day: "numeric" }),
    fullMonth: format({ month: "long", year: "numeric" }),
  };
}

/** The same, but every line says what time it is there, also those at the
 * start of a day, month or year. */
export function timesOnly(texts: LabelTexts): LabelTexts {
  const { time } = texts;
  return { ...texts, day: time, dayAndMonth: time, month: time, year: time };
}

/** The kinds of text a line can have. */
const LINE_TEXTS = ["time", "day", "dayAndMonth", "month", "year"] as const;
export type LineText = (typeof LINE_TEXTS)[number];

function textFor(id: GridLevelId, clock: boolean, daysLabelled: boolean): LineText {
  if (clock) return "time";
  if (id === "day") return "day";
  if (daysLabelled) return "dayAndMonth";
  return id === "month" ? "month" : "year";
}

/** The longest each kind of text gets. What fits is decided by this rather
 * than by the labels in view, so it changes with the zoom but not while
 * panning. */
export function longestTexts(texts: LabelTexts, measure: (text: string) => number): Record<LineText, number> {
  const moments: number[] = [];
  // Two-digit days that between them have every weekday and month, and
  // every hour.
  for (let i = 0; i < 84; i++) moments.push(Date.UTC(2027, i % 12, 20 + (i % 7), i % 24, 45));
  return Object.fromEntries(
    LINE_TEXTS.map((kind) => [kind, Math.max(...moments.map((ms) => measure(texts[kind](ms))))])
  ) as Record<LineText, number>;
}

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

/** Space between a line and its label, and around every label. */
export const LABEL_SPACE_PX = 4;

/** The width that holds any label beside a vertical timeline. */
export function stripWidth(texts: LabelTexts, width: (text: string) => number): number {
  return Math.max(...Object.values(longestTexts(texts, width))) + 2 * LABEL_SPACE_PX;
}

export interface PlacedLabel {
  ms: number;
  level: GridLevelId;
  text: string;
  /** Distance from the edge where time begins, in px. */
  start: number;
  strength: number;
}

export interface PlacedLabels {
  labels: PlacedLabel[];
  /** Whether the earliest day in view is pinned, because no label says
   * which day this is. */
  pinned: boolean;
}

/**
 * Which labels to show. Coarse levels go first and a label that would touch
 * one already placed is left out, so the finest are dropped first. A level
 * whose labels don't fit between its own lines is left out as a whole,
 * rather than showing every other one. Labels follow their line in time,
 * and may run off either end of the view.
 */
export function placeLabels(
  levels: GridLevelLines[],
  view: Pick<GridView, "lengthPx" | "direction">,
  texts: LabelTexts,
  strengthOf: (level: GridLevelLines) => number,
  /** A text's length along the timeline, in px. */
  measure: (text: string) => number,
  longest: Record<LineText, number>,
  /** Null when something else says which day it is. */
  pinSize: number | null
): PlacedLabels {
  const { lengthPx, direction } = view;
  const day = levels.find((l) => l.level.id === "day");
  const dayStrength = day ? strengthOf(day) : 0;

  const candidates = [...levels].reverse().flatMap((level) => {
    const strength = strengthOf(level);
    if (strength === 0) return [];
    const kind = textFor(level.level.id, level.level.clock, dayStrength > 0);
    if (longest[kind] + 2 * LABEL_SPACE_PX > level.spacing) return [];
    const labels = level.lines.map(({ ms, position }) => {
      const label = texts[kind](ms);
      const start = (direction === "forward" ? position : lengthPx - position) + LABEL_SPACE_PX;
      return { ms, level: level.level.id, text: label, start, strength, end: start + measure(label) };
    });
    return [{ clock: level.level.clock, labels }];
  });

  const taken: { start: number; end: number }[] = [];
  const place = (label: { start: number; end: number }) => {
    if (label.end <= 0 || label.start >= lengthPx) return false;
    if (taken.some((t) => label.start < t.end + LABEL_SPACE_PX && label.end > t.start - LABEL_SPACE_PX)) return false;
    taken.push(label);
    return true;
  };

  const saysDay =
    pinSize === null ||
    (dayStrength >= READABLE_TEXT / 2 &&
      candidates.some((c) => !c.clock && c.labels.some((l) => l.start >= 0 && l.end <= lengthPx)));
  if (!saysDay) place({ start: LABEL_SPACE_PX, end: LABEL_SPACE_PX + pinSize });

  const labels = candidates.flatMap((c) =>
    c.labels.filter(place).map(({ ms, level, text, start, strength }) => ({ ms, level, text, start, strength }))
  );
  return { labels, pinned: !saysDay };
}
