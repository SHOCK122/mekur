import type {} from "./temporal.js";
import type { Orientation } from "./timeline.js";

/**
 * Gridlines: which lines the timeline shows, where, and how strongly. Pure,
 * like the rest of the timeline's geometry; TimelineGrid.tsx draws them.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Lines of one level are never closer together than this. */
export const MIN_LINE_SPACING_PX = 48;
/** The spacing at which a level is at full strength. */
export const FULL_LINE_SPACING_PX = 72;

export type CalendarUnit = "day" | "month" | "year" | "decade";

interface GridLevelBase {
  id: string;
  /** The shortest distance between two of its lines. A day is taken as 24
   * hours, although clock changes make one a little shorter. */
  ms: number;
}

export type GridLevel = GridLevelBase & ({ clock: true } | { clock: false; unit: CalendarUnit });

/** Finest first. */
export const GRID_LEVELS = [
  { id: "minute", clock: true, ms: MINUTE_MS },
  { id: "quarter", clock: true, ms: 15 * MINUTE_MS },
  { id: "hour", clock: true, ms: HOUR_MS },
  { id: "six-hours", clock: true, ms: 6 * HOUR_MS },
  { id: "half-day", clock: true, ms: 12 * HOUR_MS },
  { id: "day", clock: false, unit: "day", ms: DAY_MS },
  { id: "month", clock: false, unit: "month", ms: 28 * DAY_MS },
  { id: "year", clock: false, unit: "year", ms: 365 * DAY_MS },
  { id: "decade", clock: false, unit: "decade", ms: 3652 * DAY_MS },
] as const satisfies readonly GridLevel[];

export type GridLevelId = (typeof GRID_LEVELS)[number]["id"];

/** How strongly to draw something whose spacing is `px`: 0 up to the least
 * spacing, 1 from the full one, and evenly in between. */
export function fadeStrength(px: number): number {
  const t = (px - MIN_LINE_SPACING_PX) / (FULL_LINE_SPACING_PX - MIN_LINE_SPACING_PX);
  return Math.min(1, Math.max(0, t));
}

const THINNEST_PX = 0.75;
const THICKEST_PX = 4;
/** How much thicker a line is than one of half its spacing. */
const THICKER_PER_DOUBLING_PX = 0.45;

/**
 * How a level's lines look, by their spacing: the further apart, the
 * thicker and darker. So the finest level is always thin, each coarser one
 * stands out from it, and all of it changes smoothly with the zoom. Lines
 * only reach the greatest thickness when thousands of px apart, so levels
 * seen together never share one.
 */
export function lineLook(px: number): { width: number; shade: number } {
  const doublings = Math.max(0, Math.log2(px / MIN_LINE_SPACING_PX));
  return {
    width: Math.min(THICKEST_PX, THINNEST_PX + THICKER_PER_DOUBLING_PX * doublings),
    shade: Math.min(1, 0.55 + 0.1 * doublings),
  };
}

export function startOfUnit(date: Temporal.PlainDate, unit: CalendarUnit): Temporal.PlainDate {
  if (unit === "day") return date;
  if (unit === "month") return date.with({ day: 1 });
  const year = unit === "year" ? date.year : Math.floor(date.year / 10) * 10;
  return date.with({ year, month: 1, day: 1 });
}

export const NEXT: Record<CalendarUnit, Temporal.DurationLike> = {
  day: { days: 1 },
  month: { months: 1 },
  year: { years: 1 },
  decade: { years: 10 },
};

/**
 * The starts of local days, months, years or decades from `startMs` up to
 * and including `endMs`. Each is the first moment of its day: where clocks
 * skip midnight, that is 01:00.
 */
export function calendarUnits(unit: CalendarUnit, startMs: number, endMs: number, timeZone: string): number[] {
  const starts: number[] = [];
  const first = Temporal.Instant.fromEpochMilliseconds(Math.floor(startMs)).toZonedDateTimeISO(timeZone).toPlainDate();
  for (let date = startOfUnit(first, unit); ; date = date.add(NEXT[unit])) {
    const ms = date.toZonedDateTime(timeZone).epochMilliseconds;
    if (ms > endMs) return starts;
    // A zone that skipped a whole day gives two days the same start.
    if (ms >= startMs && ms !== starts.at(-1)) starts.push(ms);
  }
}

/** A stretch without clock changes: from one change up to the next. */
interface Stretch {
  timeZone: string;
  from: number;
  to: number;
  offsetMs: number;
}

/** Finding a clock change is slow next to everything else here, and
 * panning asks about the same few stretches every frame. */
const stretches: Stretch[] = [];
const MAX_STRETCHES = 8;

function stretchAt(ms: number, timeZone: string): Stretch {
  const known = stretches.find((s) => s.timeZone === timeZone && s.from <= ms && ms < s.to);
  if (known) return known;
  const at = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone);
  const stretch: Stretch = {
    timeZone,
    // "previous" means strictly before, and a change may be at `ms` itself.
    from: at.add({ milliseconds: 1 }).getTimeZoneTransition("previous")?.epochMilliseconds ?? -Infinity,
    to: at.getTimeZoneTransition("next")?.epochMilliseconds ?? Infinity,
    offsetMs: at.offsetNanoseconds / 1e6,
  };
  if (stretches.length >= MAX_STRETCHES) stretches.shift();
  stretches.push(stretch);
  return stretch;
}

/**
 * The moments from `startMs` to `endMs` at which the local clock reads a
 * multiple of `stepMs` since midnight. Between two clock changes that is
 * plain arithmetic, so each such stretch is done on its own. A reading that
 * is skipped has no line. One that happens twice has two, except for steps
 * longer than an hour, whose lines would then be too close together.
 */
export function clockTimes(stepMs: number, startMs: number, endMs: number, timeZone: string): number[] {
  const times: number[] = [];
  const onceOnly = stepMs > HOUR_MS;
  // Starts early enough to know about a change just before the view.
  let from = Math.floor(startMs) - (onceOnly ? DAY_MS : 0);
  let previous: Stretch | null = null;
  while (from <= endMs) {
    const stretch = stretchAt(from, timeZone);
    const { offsetMs, to } = stretch;
    for (let ms = Math.ceil((from + offsetMs) / stepMs) * stepMs - offsetMs; ms <= endMs && ms < to; ms += stepMs) {
      if (ms < startMs) continue;
      const repeated = previous !== null && ms + offsetMs - previous.offsetMs < stretch.from;
      if (!(repeated && onceOnly)) times.push(ms);
    }
    previous = stretch;
    from = to;
  }
  return times;
}

export interface GridLine {
  ms: number;
  /** Distance from the left or top edge, in px. */
  position: number;
}

export interface GridLevelLines {
  level: (typeof GRID_LEVELS)[number];
  /** The distance between its lines, in px. */
  spacing: number;
  /** 0 to 1: how far it has faded in. */
  strength: number;
  /** Thickness in px. */
  width: number;
  /** 0 to 1: how dark it is once faded in. */
  shade: number;
  lines: GridLine[];
}

export interface GridView {
  startMs: number;
  endMs: number;
  /** The timeline's length along time, in px. */
  lengthPx: number;
  direction: Orientation["direction"];
  timeZone: string;
  /** Also include lines up to this far before the view, whose labels may
   * still reach into it. */
  beforePx?: number;
}

/** The distance between a level's lines, in px. */
export function levelSpacing(level: GridLevelBase, view: Pick<GridView, "startMs" | "endMs" | "lengthPx">): number {
  return (level.ms / (view.endMs - view.startMs)) * view.lengthPx;
}

/**
 * The lines in view: the finest level that fits and all coarser ones,
 * finest first. Where levels coincide, only the coarsest has the line.
 */
export function gridLines(view: GridView): GridLevelLines[] {
  const { startMs, endMs, lengthPx, direction, timeZone } = view;
  if (!(endMs > startMs) || lengthPx <= 0) return [];
  const fromMs = startMs - ((view.beforePx ?? 0) / lengthPx) * (endMs - startMs);
  const taken = new Set<number>();
  const result: GridLevelLines[] = [];
  for (const level of [...GRID_LEVELS].reverse()) {
    const spacing = levelSpacing(level, view);
    const strength = fadeStrength(spacing);
    if (strength === 0) break;
    const times = level.clock
      ? clockTimes(level.ms, fromMs, endMs, timeZone)
      : calendarUnits(level.unit, fromMs, endMs, timeZone);
    const lines: GridLine[] = [];
    for (const ms of times) {
      if (taken.has(ms)) continue;
      taken.add(ms);
      const fraction = (ms - startMs) / (endMs - startMs);
      lines.push({ ms, position: (direction === "forward" ? fraction : 1 - fraction) * lengthPx });
    }
    result.unshift({ level, strength, spacing, ...lineLook(spacing), lines });
  }
  return result;
}
