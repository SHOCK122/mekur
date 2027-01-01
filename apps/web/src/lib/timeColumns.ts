import type {} from "./temporal.js";
import { NEXT, startOfUnit } from "./timelineGrid.js";
import { TEXT_FROM, TEXT_READABLE_FROM } from "./timelineLabels.js";

/**
 * The columns beside a timeline that say when it is: how far in each is at
 * a zoom, and what they show. Pure; TimeColumns.tsx draws them.
 */

const DAY_MS = 24 * 60 * 60_000;

/** How long a day is on screen, in px, when zooming out has hidden the time
 * column: the time of day is of no use then. */
export const TIME_FROM_DAY_PX = 144;
/** The same for the day. Half a year fills a screen then. */
export const DAY_FROM_DAY_PX = 4;
/** And for the month. Below this only the year is left. */
export const MONTH_FROM_DAY_PX = 0.8;
/** How much further a column has to be zoomed in to be all there. */
export const FADE_ZOOM = 1.25;

export type DateUnit = "day" | "month" | "year";
/** The columns that go when zooming out, in that order. */
export const FADING = ["time", "day", "month"] as const;
export type FadingColumn = (typeof FADING)[number];

const FROM: Record<FadingColumn, number> = {
  time: TIME_FROM_DAY_PX,
  day: DAY_FROM_DAY_PX,
  month: MONTH_FROM_DAY_PX,
};

/**
 * How far in each column is at a zoom, on the scale of gridlines, so that
 * the labels' curve gives its strength: hidden at 0.85, and all there from
 * 0.9. That curve and its safeguard need it to run on a little to 1. The
 * ranges are apart, so only one column is ever on its way.
 */
export function columnFades(msPerPx: number): { id: FadingColumn; strength: number }[] {
  const dayPx = DAY_MS / msPerPx;
  return FADING.map((id) => {
    const t = Math.log(dayPx / FROM[id]) / Math.log(FADE_ZOOM);
    return { id, strength: t <= 0 ? 0 : Math.min(1, TEXT_FROM + (TEXT_READABLE_FROM - TEXT_FROM) * t) };
  });
}

/** With less than this for the events and their names, the month has no
 * column beside the day's. */
export const MIN_EVENTS_PX = 128;

/** With less than this for them beside the labels and the day, the labels
 * stand alone once the times have gone. They say the date too. */
export const MIN_BESIDE_LABELS_PX = 64;

export function labelsStandAlone(widths: { labels: number; day: number }, available: number): boolean {
  return widths.labels + widths.day + MIN_BESIDE_LABELS_PX > available;
}

/** Whether the day says its month, for want of room. It doesn't depend on
 * the zoom, or it would change halfway. */
export function monthGoesWithDay(widths: { time: number; labels: number; day: number; month: number }, available: number): boolean {
  return Math.max(widths.time, widths.labels) + widths.day + widths.month + MIN_EVENTS_PX > available;
}

export interface ColumnValue {
  /** The start of the day, month or year. */
  ms: number;
  /** How many before (negative) or after the one in the middle. */
  offset: number;
}

/** The day, month or year at a moment, by the local clock, with this many
 * before and after it. */
export function valuesAround(unit: DateUnit, ms: number, timeZone: string, neighbours: number): ColumnValue[] {
  const date = startOfUnit(
    Temporal.Instant.fromEpochMilliseconds(Math.floor(ms)).toZonedDateTimeISO(timeZone).toPlainDate(),
    unit
  );
  const startOf = (day: Temporal.PlainDate) => day.toZonedDateTime(timeZone).epochMilliseconds;
  const walk = (way: 1 | -1): ColumnValue[] => {
    const found: ColumnValue[] = [];
    let last = startOf(date);
    for (let next = date; found.length < neighbours; ) {
      next = way === 1 ? next.add(NEXT[unit]) : next.subtract(NEXT[unit]);
      const start = startOf(next);
      // A day that a zone skipped begins where the next one does.
      if (start === last || (way === -1 && !isStartOf(next, start, timeZone))) continue;
      last = start;
      found.push({ ms: start, offset: way * (found.length + 1) });
    }
    return found;
  };
  return [...walk(-1).reverse(), { ms: startOf(date), offset: 0 }, ...walk(1)];
}

function isStartOf(date: Temporal.PlainDate, ms: number, timeZone: string): boolean {
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).toPlainDate().equals(date);
}

// ---------------------------------------------------------------------------
// Moving the timeline with them
// ---------------------------------------------------------------------------

export type TimeColumnId = "time" | DateUnit;

/** How far dragging a column moves the timeline in a second, at most. */
export const MAX_DRAG_PER_SECOND_MS = 7 * DAY_MS;
/** The same for the year column. */
export const MAX_YEAR_DRAG_PER_SECOND_MS = 49 * DAY_MS;
/** A pause between two movements counts for this much at most, or one after
 * a pause could make up for it. */
const LONGEST_PAUSE_MS = 100;

/** How far to move for a drag of `byMs` that took `elapsedMs`. What is over
 * the limit is dropped, so that nothing goes on after the drag. */
export function limitedDrag(column: TimeColumnId, byMs: number, elapsedMs: number): number {
  const perSecond = column === "year" ? MAX_YEAR_DRAG_PER_SECOND_MS : MAX_DRAG_PER_SECOND_MS;
  const limit = (perSecond * Math.min(Math.max(0, elapsedMs), LONGEST_PAUSE_MS)) / 1000;
  return Math.min(limit, Math.max(-limit, byMs));
}

/** The same local time some days, months or years later. In a shorter month
 * that is its last day. */
export function unitsLater(unit: DateUnit, ms: number, by: number, timeZone: string): number {
  const at = Temporal.Instant.fromEpochMilliseconds(Math.floor(ms)).toZonedDateTimeISO(timeZone);
  return at.add({ [`${unit}s`]: by }).epochMilliseconds;
}
