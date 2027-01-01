import type { RecurrenceRule } from "@schedule-app/shared";
import { rankBetween } from "./fractionalRank.js";
import { occupiedUntil } from "./timeline.js";
import type { Orientation, Viewport, Placement, Placeable } from "./timeline.js";
import {
  findOverride,
  movedSeries,
  withOverride,
  withoutOverride,
  type SeriesFields,
} from "./recurrence.js";
import { historyFollowing } from "./occurrenceKeys.js";
import { movingOccurrence } from "./seriesTimes.js";

/**
 * Pointer maths for the timeline, kept pure and separate from the
 * component. Every one of these has to behave correctly under four
 * orientations and two base edges, and sign errors there are both easy to
 * introduce and hard to spot by eye -- so they are tested rather than
 * inspected.
 */

export type ResizeEdge = "start" | "end";

/** Size of the viewport along the time axis. */
export function timeAxisSize(orientation: Orientation, viewport: Viewport): number {
  return orientation.axis === "horizontal" ? viewport.width : viewport.height;
}

/** Size of the viewport along the stacking axis. */
export function stackAxisSize(orientation: Orientation, viewport: Viewport): number {
  return orientation.axis === "horizontal" ? viewport.height : viewport.width;
}

/**
 * Converts a pointer movement into a time delta in milliseconds.
 *
 * Dragging right always means "later" in a forward horizontal layout, and
 * always means "earlier" when the axis is reversed. Getting this wrong
 * makes events move the opposite way from the pointer, which feels broken
 * immediately.
 */
export function timeDeltaFromDrag(
  deltaX: number,
  deltaY: number,
  orientation: Orientation,
  viewport: Viewport,
  spanMs: number
): number {
  const along = orientation.axis === "horizontal" ? deltaX : deltaY;
  const size = timeAxisSize(orientation, viewport);
  if (size <= 0) return 0;
  const signed = orientation.direction === "forward" ? along : -along;
  return (signed / size) * spanMs;
}

/**
 * Which lane a pointer sits over. Lane 0 is against the base, and lanes
 * increase away from it -- so the arithmetic inverts depending on which
 * edge the base is.
 */
export function laneFromPointer(
  x: number,
  y: number,
  orientation: Orientation,
  viewport: Viewport
): number {
  const { laneSize } = viewport;
  if (laneSize <= 0) return 0;

  let distanceFromBase: number;
  switch (orientation.base) {
    case "bottom":
      distanceFromBase = viewport.height - y;
      break;
    case "top":
      distanceFromBase = y;
      break;
    case "left":
      distanceFromBase = x;
      break;
    case "right":
      distanceFromBase = viewport.width - x;
      break;
  }
  return Math.max(0, Math.floor(distanceFromBase / laneSize));
}

export interface ResizeResult {
  startTime: string;
  /** Null means the event stays (or becomes) open-ended. */
  endTime: string | null;
}

/**
 * Applies a drag on one edge of an event.
 *
 * Dragging the start edge moves the start only, so duration changes rather
 * than the event sliding. A minimum duration is enforced so an event can't
 * be dragged inside-out into a negative span -- the edges swap visually
 * long before the data would allow it.
 */
export function resizeEvent(
  current: { startTime: string; endTime?: string | null },
  edge: ResizeEdge,
  timeDeltaMs: number,
  minimumDurationMs = 60_000
): ResizeResult {
  const start = new Date(current.startTime).getTime();
  const end = current.endTime ? new Date(current.endTime).getTime() : null;

  if (edge === "start") {
    const proposed = start + timeDeltaMs;
    // Can't push the start past the end (less the minimum duration).
    const clamped = end === null ? proposed : Math.min(proposed, end - minimumDurationMs);
    return {
      startTime: new Date(clamped).toISOString(),
      endTime: end === null ? null : new Date(end).toISOString(),
    };
  }

  // Dragging the end of an open-ended event gives it a definite end,
  // which is a reasonable reading of the gesture.
  const base = end ?? start + minimumDurationMs;
  const proposed = base + timeDeltaMs;
  const clamped = Math.max(proposed, start + minimumDurationMs);
  return {
    startTime: new Date(start).toISOString(),
    endTime: new Date(clamped).toISOString(),
  };
}

/** Moves an event in time without changing its duration. */
export function moveEvent(
  current: { startTime: string; endTime?: string | null },
  timeDeltaMs: number
): ResizeResult {
  const start = new Date(current.startTime).getTime() + timeDeltaMs;
  const end = current.endTime ? new Date(current.endTime).getTime() + timeDeltaMs : null;
  return {
    startTime: new Date(start).toISOString(),
    endTime: end === null ? null : new Date(end).toISOString(),
  };
}

/**
 * The rank an event needs to sit at `targetLane`.
 *
 * Dragging away from the base raises priority, so the new rank is placed
 * between the ranks currently occupying the lanes either side of the
 * target. Returns null when the event is already effectively there, so
 * callers can skip a pointless write.
 */
export function rankForLane<T extends Placeable>(
  movingId: string,
  targetLane: number,
  placements: Placement<T>[]
): string | null {
  const others = placements
    .filter((p) => p.item.id !== movingId)
    .sort((a, b) => a.lane - b.lane);

  if (others.length === 0) return null;

  // Ranks of the occupants immediately below and above the target lane.
  const below = others.filter((p) => p.lane < targetLane).pop();
  const above = others.find((p) => p.lane >= targetLane);

  const lower = below ? below.item.rank : null;
  const upper = above ? above.item.rank : null;

  if (lower === null && upper === null) return null;
  if (lower !== null && upper !== null && lower >= upper) {
    // Shouldn't happen with sorted unique ranks, but generating a rank
    // from an inverted pair would throw -- fall back to the top.
    return rankBetween(upper, null);
  }
  return rankBetween(lower, upper);
}

// ---------------------------------------------------------------------------
// Keyboard alternatives to dragging (WCAG 2.5.7)
// ---------------------------------------------------------------------------

/** What an arrow key asks for. `direction` is +1 for later (time) or
 * higher priority (rank), -1 for the opposite. */
export type KeyboardAdjustment =
  | { kind: "move"; direction: 1 | -1 }
  | { kind: "resize"; edge: ResizeEdge; direction: 1 | -1 }
  | { kind: "rank"; direction: 1 | -1 };

export interface KeyModifiers {
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/** The arrow keys along the time axis, as [earlier, later] in screen
 * terms -- the same sign convention as `timeDeltaFromDrag`. */
export function timeAxisKeys(orientation: Orientation): [string, string] {
  const keys: [string, string] =
    orientation.axis === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  return orientation.direction === "forward" ? keys : [keys[1], keys[0]];
}

/** The arrow keys across the time axis, as [toward base, away from base].
 * Away from the base is higher priority, as with dragging. */
export function stackAxisKeys(orientation: Orientation): [string, string] {
  switch (orientation.base) {
    case "bottom":
      return ["ArrowDown", "ArrowUp"];
    case "top":
      return ["ArrowUp", "ArrowDown"];
    case "left":
      return ["ArrowLeft", "ArrowRight"];
    case "right":
      return ["ArrowRight", "ArrowLeft"];
  }
}

/**
 * Maps a key press on a focused event to the drag it stands in for:
 * arrows along time move it, Shift+arrows move its end, Alt+Shift+arrows
 * move its start, and arrows across time re-rank it.
 *
 * Plain Alt is left alone because Alt+Left/Right is browser history
 * navigation, and Ctrl/Meta combinations because they belong to the
 * browser or OS. Returns null for anything that isn't ours, so the caller
 * lets the key through.
 */
export function keyboardAdjustment(
  key: string,
  modifiers: KeyModifiers,
  orientation: Orientation
): KeyboardAdjustment | null {
  if (modifiers.ctrlKey || modifiers.metaKey) return null;

  const [earlier, later] = timeAxisKeys(orientation);
  if (key === earlier || key === later) {
    const direction = key === later ? 1 : -1;
    if (!modifiers.shiftKey) {
      return modifiers.altKey ? null : { kind: "move", direction };
    }
    return { kind: "resize", edge: modifiers.altKey ? "start" : "end", direction };
  }

  const [toward, away] = stackAxisKeys(orientation);
  if ((key === toward || key === away) && !modifiers.shiftKey && !modifiers.altKey) {
    return { kind: "rank", direction: key === away ? 1 : -1 };
  }
  return null;
}

/** Round step sizes, ascending, for keyboard nudges. */
const KEYBOARD_STEPS_MS = [
  1, 5, 15, 30, 60, 5 * 60, 15 * 60, 30 * 60, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400,
  7 * 86400, 30 * 86400,
].map((s) => s * 1000);

/**
 * How far one key press moves an event: the largest round step that is at
 * most ~1% of the visible span (15 minutes on a day view), so a press is a
 * visible but fine adjustment at every zoom level.
 */
export function keyboardStepMs(spanMs: number): number {
  const target = spanMs / 96;
  let step = KEYBOARD_STEPS_MS[0]!;
  for (const candidate of KEYBOARD_STEPS_MS) {
    if (candidate <= target) step = candidate;
  }
  return step;
}

/** How far a press may move, in px, and still be a click. Further, and it
 * is a drag. A finger is less steady than a mouse. */
export function isClick(deltaX: number, deltaY: number, pointerType: string): boolean {
  return Math.hypot(deltaX, deltaY) <= (pointerType === "mouse" ? 4 : 10);
}

/** The time at a point on the canvas, `x` and `y` from its top left. */
export function timeAtPoint(
  x: number,
  y: number,
  orientation: Orientation,
  viewport: Viewport,
  viewStartMs: number,
  spanMs: number
): number {
  const fromLeading = timeDeltaFromDrag(x, y, orientation, viewport, spanMs);
  return viewStartMs + (orientation.direction === "forward" ? fromLeading : spanMs + fromLeading);
}

/**
 * The nearest round local time, in steps that suit the zoom: those of
 * keyboardStepMs, up to whole days. By the local clock, so that days start
 * at midnight and the steps are still round after a change of clocks.
 */
export function roundToZoom(timeMs: number, spanMs: number, timeZone: string): Date {
  const seconds = keyboardStepMs(spanMs) / 1000;
  const [smallestUnit, unitSeconds] =
    seconds >= 86400
      ? (["day", seconds] as const)
      : seconds >= 3600
        ? (["hour", 3600] as const)
        : seconds >= 60
          ? (["minute", 60] as const)
          : (["second", 1] as const);
  const rounded = Temporal.Instant.fromEpochMilliseconds(Math.round(timeMs))
    .toZonedDateTimeISO(timeZone)
    .round({ smallestUnit, roundingIncrement: seconds / unitSeconds });
  return new Date(rounded.epochMilliseconds);
}

/**
 * The rank that moves an event one place up (+1) or down (-1) in priority,
 * and the event it passes.
 *
 * Only events it competes with for lanes count -- those overlapping it,
 * label extents and gap included, exactly as `assignLanes` decides -- because
 * passing an event elsewhere on the timeline changes nothing visible. The
 * new rank is placed against the passed event's *global* neighbour, so it
 * can never tie with a non-overlapping event's rank.
 */
export function rankStep<T extends Placeable>(
  movingId: string,
  direction: 1 | -1,
  items: T[],
  viewEndMs: number,
  gapMs = 0
): { rank: string; past: T } | null {
  const moving = items.find((i) => i.id === movingId);
  if (!moving) return null;

  const effectiveEnd = (i: Placeable) => occupiedUntil(i, viewEndMs, gapMs);
  const overlaps = (i: Placeable) =>
    i.startMs < effectiveEnd(moving) && moving.startMs < effectiveEnd(i);

  const others = items
    .filter((i) => i.id !== movingId)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));

  if (direction === 1) {
    const past = others.find((i) => i.rank > moving.rank && overlaps(i));
    if (!past) return null;
    const next = others.find((i) => i.rank > past.rank);
    return { rank: rankBetween(past.rank, next?.rank ?? null), past };
  }

  const past = [...others].reverse().find((i) => i.rank < moving.rank && overlaps(i));
  if (!past) return null;
  const previous = [...others].reverse().find((i) => i.rank < past.rank);
  return { rank: rankBetween(previous?.rank ?? null, past.rank), past };
}

/**
 * How far to pan the view (ms, positive = later) so a keyboard change
 * doesn't carry an event off screen and unmount its focused label.
 *
 * `start` is the labelled occurrence's start before and after the press;
 * `end` is its end, given when the end is the edge to follow -- the edge
 * being resized, or for an occurrence already in progress at the view's
 * start, the end of a move that carries it earlier. The view follows that
 * edge so it stays at least `marginMs` inside, but only in the direction
 * it moved, so nudging an event that sits near one edge never pans the
 * other way.
 *
 * An edge that was already off screen before the press is not followed:
 * there was nothing on screen to keep, and chasing it would jump the view
 * by however far away it was, not by one step.
 *
 * Following the end may carry the start off the earlier edge: an
 * occurrence stays rendered while any of it overlaps the view, and its
 * label is pinned to the view's start while its own start is off screen.
 */
export function panToKeepInView(
  view: { startMs: number; endMs: number },
  start: { before: number; after: number },
  end: { before: number; after: number } | null,
  marginMs: number
): number {
  const margin = Math.min(marginMs, (view.endMs - view.startMs) / 4);
  const low = view.startMs + margin;
  const high = view.endMs - margin;
  const followed = end ?? start;

  if (followed.before < view.startMs || followed.before > view.endMs) return 0;

  let pan = 0;
  if (followed.after > followed.before && followed.after > high) pan = followed.after - high;
  if (followed.after < followed.before && followed.after < low) pan = followed.after - low;
  return pan;
}

/** New times (and optionally rank) from a drag or keyboard change. */
export interface TimelineChange {
  startTime: string;
  /** Absent for open-ended. */
  endTime?: string;
  rank?: string;
  /** The series' rule, when these times were worked out for one that has
   * gained its time zone (startingUnderPointer). Otherwise it follows the
   * start. */
  recurrence?: RecurrenceRule;
  /** Set for a series with several times of day: the occurrence that was
   * picked up (its recurrenceId). `startTime` and `endTime` are then where
   * that one goes, not the series' own start and end. */
  grabbed?: string;
}

/** The fields a timeline change can touch. */
export type TimelineFields = SeriesFields & { rank?: string };

const CHANGED_FIELDS = [
  "startTime",
  "endTime",
  "rank",
  "recurrence",
  "skippedOccurrences",
  "occurrenceOverrides",
  "history",
] as const;

/**
 * An event with a drag or keyboard change applied.
 *
 * With no `occurrence`, the change is to the whole series. A
 * monthly/yearly pattern follows a moved start ("the third Tuesday",
 * dragged a day later, becomes "the third Wednesday"), exactly as in the
 * editor; otherwise the moved start wouldn't be an occurrence of its own
 * series and would vanish mid-drag. Chosen weekdays move along too
 * (movedWithStart). A daily or weekly series gains its time zone, if it had
 * none. Skips and moves follow too
 * (exceptionsFollowingStart), so moving a series doesn't quietly undo
 * them, and so does what was checked off (historyFollowing). Moved past its end, a series keeps one occurrence (movedSeries).
 *
 * In a series with several times of day, `change.grabbed` says which
 * occurrence was moved, and so which of the times (movingOccurrence).
 *
 * With an `occurrence` (its recurrenceId), only that occurrence moves:
 * the times become its override, and an override that lands back exactly
 * where the series has it is removed rather than kept as a no-op move. A
 * rank always belongs to the series, which shares one row.
 *
 * Changes compose: applying one to the result of another is how a drag
 * builds on a change still being saved.
 */
export function applyTimelineChange<T extends TimelineFields>(
  event: T,
  change: TimelineChange,
  occurrence: Date | null
): T {
  const ranked = change.rank ? { ...event, rank: change.rank } : event;
  if (occurrence) {
    const times = { startTime: change.startTime, endTime: change.endTime };
    const current = occurrenceTimes(event, occurrence);
    if (current.startTime === times.startTime && current.endTime === times.endTime) return ranked;
    const occurrenceOverrides = isSeriesTimes(event, occurrence, times)
      ? withoutOverride(event.occurrenceOverrides, occurrence)
      : withOverride(event.occurrenceOverrides, occurrence, times);
    return { ...ranked, occurrenceOverrides };
  }
  if (change.grabbed) {
    const series = movingOccurrence(event, new Date(change.grabbed), change);
    return series ? { ...ranked, ...series.fields } : ranked;
  }
  const moved = { ...ranked, startTime: change.startTime, endTime: change.endTime };
  if (!event.recurrence || (change.startTime === event.startTime && !change.recurrence)) return moved;
  const next = { ...moved, ...movedSeries(event, change.startTime, change.recurrence) };
  const history = historyFollowing(event, next, new Date());
  return history === event.history ? next : { ...next, history };
}

/** The times one occurrence has: where it was moved to, or else where the
 * series puts it (its recurrenceId, lasting as long as the series -- the
 * same fixed duration expandOccurrences gives every occurrence). */
export function occurrenceTimes(
  event: TimelineFields,
  occurrence: Date
): { startTime: string; endTime?: string } {
  const override = findOverride(event.occurrenceOverrides, occurrence);
  if (override) return { startTime: override.startTime, endTime: override.endTime };
  const startTime = occurrence.toISOString();
  if (event.endTime === undefined) return { startTime, endTime: undefined };
  const durationMs = new Date(event.endTime).getTime() - new Date(event.startTime).getTime();
  return { startTime, endTime: new Date(occurrence.getTime() + durationMs).toISOString() };
}

function isSeriesTimes(
  event: TimelineFields,
  occurrence: Date,
  times: { startTime: string; endTime?: string }
): boolean {
  if (new Date(times.startTime).getTime() !== occurrence.getTime()) return false;
  if (event.endTime === undefined || times.endTime === undefined) {
    return event.endTime === undefined && times.endTime === undefined;
  }
  const seriesMs = new Date(event.endTime).getTime() - new Date(event.startTime).getTime();
  const ms = new Date(times.endTime).getTime() - new Date(times.startTime).getTime();
  return ms === seriesMs;
}

/** Every field a timeline change can touch, as `event` has them (absent
 * ones as `undefined`): what undo checks is still as the change left it. */
export function timelineFields(event: TimelineFields): Required<{ [K in keyof TimelineFields]: TimelineFields[K] | undefined }> {
  const fields = {} as Record<string, unknown>;
  for (const key of CHANGED_FIELDS) fields[key] = event[key];
  return fields as ReturnType<typeof timelineFields>;
}

/** The fields `next` changed from `before`, as a save sends them. An end
 * removed (open-ended) is kept as an explicit `undefined`. */
export function changedFields<T extends TimelineFields>(before: T, next: T): Partial<TimelineFields> {
  const changes: Partial<TimelineFields> = {};
  for (const key of CHANGED_FIELDS) {
    if (next[key] !== before[key]) (changes as Record<string, unknown>)[key] = next[key];
  }
  return changes;
}
