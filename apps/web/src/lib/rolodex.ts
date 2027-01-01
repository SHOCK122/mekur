import type { TimeDirection } from "./timeline.js";

/** One start in view, as a name in the rolodex. */
export interface RolodexEntry {
  /** Stays the same while the view moves, so that focus isn't lost. */
  key: string;
  startMs: number;
}

/** A place in the list: at an entry, or part of the way to the next one.
 * Needed beside the time in the middle of the view, because several events
 * can start at the same time. */
export interface Spot {
  key: string;
  /** 0 at the entry, up to 1 at the one after it. */
  fraction: number;
}

export function inTimeOrder<T extends RolodexEntry>(entries: T[]): T[] {
  return [...entries].sort((a, b) => a.startMs - b.startMs || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** The time at a place in the list, counted in entries. */
export function timeAt(entries: readonly RolodexEntry[], index: number): number {
  const from = entries[Math.floor(index)]!;
  const next = entries[Math.floor(index) + 1];
  return next ? from.startMs + (next.startMs - from.startMs) * (index - Math.floor(index)) : from.startMs;
}

export const spotAt = (entries: readonly RolodexEntry[], index: number): Spot => ({
  key: entries[Math.floor(index)]!.key,
  fraction: index - Math.floor(index),
});

/** Where the list is when the view is centred on a time: at `spot` if that
 * is still there, or else between the starts before and after it. */
export function indexAt(entries: readonly RolodexEntry[], centreMs: number, spot: Spot | null): number {
  if (spot) {
    const at = entries.findIndex(({ key }) => key === spot.key);
    const index = Math.min(at + spot.fraction, entries.length - 1);
    // Times are in whole ms, except on the way from one to the next.
    if (at >= 0 && Math.abs(timeAt(entries, index) - centreMs) < 1) return index;
  }
  let [low, high] = [0, entries.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (entries[middle]!.startMs <= centreMs) low = middle + 1;
    else high = middle;
  }
  const before = entries[low - 1];
  const after = entries[low];
  if (!before) return 0;
  if (!after) return entries.length - 1;
  return low - 1 + (centreMs - before.startMs) / (after.startMs - before.startMs);
}

export interface RolodexView {
  startMs: number;
  endMs: number;
  lengthPx: number;
  direction: TimeDirection;
  /** Taken at the edge where the past is, by names of what is in progress. */
  takenPx: number;
}

export interface RolodexRow<T> {
  entry: T;
  /** The name's top edge, in px from the top of the view. */
  top: number;
  /** Where the event starts in the view, in px from the top. */
  startPx: number;
  /** Whether there is room for it. The others are drawn only for the
   * keyboard and screen readers. */
  shown: boolean;
}

/** Names drawn past each end of what can be seen, for Tab to go to. */
export const ROWS_BEYOND = 3;

/** The names near the visible part: in time order, one line each, with the
 * one at `index` in the middle of the view. */
export function rolodexRows<T extends RolodexEntry>(
  entries: readonly T[],
  index: number,
  { startMs, endMs, lengthPx, direction, takenPx }: RolodexView,
  nameHeight: number
): RolodexRow<T>[] {
  const reach = lengthPx / 2 / nameHeight + ROWS_BEYOND;
  const first = Math.max(0, Math.ceil(index - reach));
  const forward = direction === "forward";
  const [from, to] = forward ? [takenPx, lengthPx] : [0, lengthPx - takenPx];
  return entries.slice(first, Math.floor(index + reach) + 1).map((entry, i) => {
    const away = (first + i - index) * (forward ? 1 : -1);
    const top = lengthPx / 2 - nameHeight / 2 + away * nameHeight;
    const fraction = Math.max(0, Math.min(1, (entry.startMs - startMs) / (endMs - startMs)));
    return {
      entry,
      top,
      startPx: (forward ? fraction : 1 - fraction) * lengthPx,
      shown: top >= from - 0.5 && top + nameHeight <= to + 0.5,
    };
  });
}

/** A turn of a mouse wheel is at least this far, in px. */
const NOTCH_PX = 50;
/** After this long, what is left of a small movement is forgotten. */
const WHEEL_PAUSE_MS = 250;

/** What small wheel movements have added up to. */
export interface WheelSum {
  px: number;
  at: number;
}

/**
 * How many entries a wheel event moves, and what is left over. One turn of a
 * mouse wheel is one entry, however far the browser says it is: that differs
 * between browsers, systems and settings. The many small movements of a
 * trackpad add up.
 */
export function wheelSteps(
  sum: WheelSum,
  { deltaY, deltaMode, timeStamp }: Pick<WheelEvent, "deltaY" | "deltaMode" | "timeStamp">
): { steps: -1 | 0 | 1; sum: WheelSum } {
  const way = Math.sign(deltaY) as -1 | 0 | 1;
  // In lines or pages (deltaMode 1 and 2) it is always a wheel.
  if (deltaMode !== 0 || Math.abs(deltaY) >= NOTCH_PX) return { steps: way, sum: { px: 0, at: timeStamp } };
  const goesOn = timeStamp - sum.at < WHEEL_PAUSE_MS && Math.sign(sum.px) !== -way;
  const px = (goesOn ? sum.px : 0) + deltaY;
  if (Math.abs(px) < NOTCH_PX) return { steps: 0, sum: { px, at: timeStamp } };
  return { steps: way, sum: { px: px - way * NOTCH_PX, at: timeStamp } };
}
