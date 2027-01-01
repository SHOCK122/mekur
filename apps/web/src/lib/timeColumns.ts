import type {} from "./temporal.js";
import { NEXT, startOfUnit } from "./timelineGrid.js";

/**
 * The columns beside a timeline that say when it is: which there are at a
 * zoom, and what they show. Pure; TimeColumns.tsx draws them.
 */

const DAY_MS = 24 * 60 * 60_000;

/** How long a day has to be, in px, for the time of day to be of use. */
export const TIME_FROM_DAY_PX = 144;
/** And for the day to be. Below this, half a year fills a screen. */
export const DAY_FROM_DAY_PX = 4;
/** And for the month. Below this only the year is left. */
export const MONTH_FROM_DAY_PX = 0.8;

export type DateUnit = "day" | "month" | "year";
export type TimeColumn = "time" | DateUnit;

/** The columns at a zoom, from the timeline outwards. */
export function columnsAt(msPerPx: number): TimeColumn[] {
  const dayPx = DAY_MS / msPerPx;
  if (dayPx < MONTH_FROM_DAY_PX) return ["year"];
  return [
    ...(dayPx >= TIME_FROM_DAY_PX ? (["time"] as const) : []),
    ...(dayPx >= DAY_FROM_DAY_PX ? (["day"] as const) : []),
    "month",
  ];
}

/** With less than this for the events and their names, the month has no
 * column of its own. */
export const MIN_EVENTS_PX = 128;

/** The columns for the room there is. Only the month can go, as it is said
 * with the day then: what time and day it is always stays. */
export function columnsThatFit(columns: TimeColumn[], widths: Record<TimeColumn, number>, available: number): TimeColumn[] {
  const fits = (some: TimeColumn[]) => some.reduce((sum, column) => sum + widths[column], MIN_EVENTS_PX) <= available;
  if (fits(columns) || !columns.includes("day")) return columns;
  return columns.filter((column) => column !== "month");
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
