/**
 * Timeline layout. Everything here is pure: given a time window, an
 * orientation and a set of occurrences, it returns positions. No DOM, no
 * React, so the geometry can be tested without rendering anything.
 */

// ---------------------------------------------------------------------------
// Zoom scales
// ---------------------------------------------------------------------------

export interface TimeScale {
  label: string;
  seconds: number;
}

const SECOND = 1;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
// Calendar months and years vary in length. These are averages used purely
// for choosing a zoom level -- actual occurrence times always come from the
// real calendar via the recurrence rules, never from these constants.
const MONTH = 30.436875 * DAY;
const YEAR = 365.2425 * DAY;

/**
 * Human-significant spans, ascending. Deliberately a plain data table so
 * the range can be extended in either direction without touching any
 * logic -- the requirement is to reach far smaller and far larger scales
 * later, and nothing here assumes these particular bounds.
 */
export const TIME_SCALES: TimeScale[] = [
  { label: "1 minute", seconds: MINUTE },
  { label: "5 minutes", seconds: 5 * MINUTE },
  { label: "15 minutes", seconds: 15 * MINUTE },
  { label: "30 minutes", seconds: 30 * MINUTE },
  { label: "1 hour", seconds: HOUR },
  { label: "3 hours", seconds: 3 * HOUR },
  { label: "6 hours", seconds: 6 * HOUR },
  { label: "12 hours", seconds: 12 * HOUR },
  { label: "1 day", seconds: DAY },
  { label: "3 days", seconds: 3 * DAY },
  { label: "1 week", seconds: WEEK },
  { label: "2 weeks", seconds: 2 * WEEK },
  { label: "1 month", seconds: MONTH },
  { label: "3 months", seconds: 3 * MONTH },
  { label: "6 months", seconds: 6 * MONTH },
  { label: "1 year", seconds: YEAR },
  { label: "2 years", seconds: 2 * YEAR },
  { label: "5 years", seconds: 5 * YEAR },
  { label: "13 years", seconds: 13 * YEAR },
];

export const DEFAULT_SCALE_INDEX = TIME_SCALES.findIndex((s) => s.seconds === DAY);

/** Nearest human-significant scale to an arbitrary span, by ratio rather
 * than absolute difference -- at these magnitudes "twice as long" matters
 * far more than "a million seconds longer". */
export function snapToScale(spanSeconds: number): TimeScale {
  if (spanSeconds <= TIME_SCALES[0]!.seconds) return TIME_SCALES[0]!;
  const last = TIME_SCALES[TIME_SCALES.length - 1]!;
  if (spanSeconds >= last.seconds) return last;

  let best = TIME_SCALES[0]!;
  let bestRatio = Infinity;
  for (const scale of TIME_SCALES) {
    const ratio = spanSeconds > scale.seconds
      ? spanSeconds / scale.seconds
      : scale.seconds / spanSeconds;
    if (ratio < bestRatio) {
      bestRatio = ratio;
      best = scale;
    }
  }
  return best;
}

/** Continuous zoom: multiplies the current span, limited to the smallest
 * and largest scale. It never snaps to a scale in between; snapToScale only
 * picks the label. */
export function zoomSpan(currentSeconds: number, factor: number): number {
  const smallest = TIME_SCALES[0]!.seconds;
  const largest = TIME_SCALES[TIME_SCALES.length - 1]!.seconds;
  return Math.min(largest, Math.max(smallest, currentSeconds * factor));
}

// ---------------------------------------------------------------------------
// Orientation
// ---------------------------------------------------------------------------

export type Axis = "horizontal" | "vertical";
/** "forward" puts the past at the start of the axis (left, or top). */
export type TimeDirection = "forward" | "reverse";
/** Which edge events stack away from. */
export type BaseEdge = "bottom" | "top" | "left" | "right";

export interface Orientation {
  axis: Axis;
  direction: TimeDirection;
  base: BaseEdge;
}

export const DEFAULT_ORIENTATION: Orientation = {
  axis: "horizontal",
  direction: "forward",
  base: "bottom",
};

/** Base edges that make sense for each axis: the base must be
 * perpendicular to the time axis, or events would stack along time. */
export function validBases(axis: Axis): BaseEdge[] {
  return axis === "horizontal" ? ["bottom", "top"] : ["left", "right"];
}

export function isValidOrientation(orientation: Orientation): boolean {
  return validBases(orientation.axis).includes(orientation.base);
}

// ---------------------------------------------------------------------------
// Positioning
// ---------------------------------------------------------------------------

export interface Viewport {
  width: number;
  height: number;
  /** Thickness of one stack lane, along the axis perpendicular to time. */
  laneSize: number;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where a moment sits along the time axis, as a 0..1 fraction. Values
 * outside that range mean the moment is off-screen, which callers may
 * still want (an event can start before the window and end inside it). */
export function timeFraction(at: Date, viewStart: Date, viewEnd: Date): number {
  const span = viewEnd.getTime() - viewStart.getTime();
  if (span <= 0) return 0;
  return (at.getTime() - viewStart.getTime()) / span;
}

/**
 * Converts a time span and a lane index into a rectangle: the lane's own
 * slice of the stacking axis.
 *
 * `lane` 0 sits against the base; higher lanes are further from it. Under
 * fractional ordering, higher-ranked (more important) events get higher
 * lanes, which is what "highest priority on top relative to the base"
 * means in every orientation.
 */
export function rectFor(
  startFraction: number,
  endFraction: number,
  lane: number,
  orientation: Orientation,
  viewport: Viewport
): Rect {
  const { width, height, laneSize } = viewport;

  // Reverse direction flips the time axis; the two fractions swap so the
  // rectangle keeps a positive extent.
  const [from, to] =
    orientation.direction === "forward"
      ? [startFraction, endFraction]
      : [1 - endFraction, 1 - startFraction];

  const laneOffset = lane * laneSize;

  if (orientation.axis === "horizontal") {
    const left = from * width;
    const rectWidth = Math.max(0, (to - from) * width);
    // Base at the bottom means measuring up from the bottom edge.
    const top =
      orientation.base === "bottom" ? height - laneOffset - laneSize : laneOffset;
    return { left, top, width: rectWidth, height: laneSize };
  }

  const top = from * height;
  const rectHeight = Math.max(0, (to - from) * height);
  const left = orientation.base === "left" ? laneOffset : width - laneOffset - laneSize;
  return { left, top, width: laneSize, height: rectHeight };
}

/**
 * How far an event's fill reaches past its own lane to the base, and on
 * which side. The fill fades from the lane all the way to the base, but
 * the event itself -- its label, resize handles and hit area -- stays in
 * its lane (`rectFor`), so it never covers the events in lower lanes.
 * Applied as a negative inset on that side of the fill.
 */
export function fillToBase(
  lane: number,
  orientation: Orientation,
  laneSize: number
): { side: BaseEdge; px: number } {
  return { side: orientation.base, px: lane * laneSize };
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/**
 * How an occurrence is drawn. With an end it is a span. With no end it is
 * a moment -- it happens at its start and doesn't run on ("Bedtime 22:30")
 * -- unless the item is marked continuous, when it extends to the edge of
 * the view as open-ended items always used to.
 */
export type OccurrenceShape = "span" | "moment" | "continuous";

export function occurrenceShape(end: Date | null, continuous: boolean | undefined): OccurrenceShape {
  if (end !== null) return "span";
  return continuous ? "continuous" : "moment";
}

/**
 * When a series' occupancy of its lane ends: null while any occurrence is
 * continuous (it reaches the edge of the view), otherwise the latest end,
 * a moment ending where it starts. Its label is added on top of this by
 * `occupiedUntil`.
 */
export function seriesEndMs(
  occurrences: { start: Date; end: Date | null }[],
  continuous: boolean | undefined
): number | null {
  let latest = -Infinity;
  for (const o of occurrences) {
    const shape = occurrenceShape(o.end, continuous);
    if (shape === "continuous") return null;
    latest = Math.max(latest, (o.end ?? o.start).getTime());
  }
  return latest;
}

// ---------------------------------------------------------------------------
// Overlap resolution
// ---------------------------------------------------------------------------

export interface Placeable {
  id: string;
  startMs: number;
  /** Null for continuous items: they have no end, extend to the edge of
   * the view and fade out, but still occupy a lane so their text can't
   * collide. A moment ends where it starts. */
  endMs: number | null;
  /** Fractional rank. Higher sorts later and stacks further from the base. */
  rank: string;
  /** How far the item's label reaches along the time axis from `startMs`,
   * in ms. A name longer than its event overhangs the end, and the lane
   * stays taken until the name is done. */
  labelMs?: number;
}

/**
 * When an item's lane is free again: the later of its end and the end of
 * its label, plus `gapMs`. Shared by lane assignment and keyboard
 * re-ranking so both agree on what overlaps what.
 */
export function occupiedUntil(item: Placeable, viewEndMs: number, gapMs = 0): number {
  return Math.max(item.endMs ?? viewEndMs, item.startMs + (item.labelMs ?? 0)) + gapMs;
}

export interface Placement<T extends Placeable> {
  item: T;
  lane: number;
}

/**
 * Assigns each item the lowest lane not already taken by something it
 * overlaps -- the classic interval-graph sweep, O(n log n).
 *
 * Only items overlapping *within the visible window* compete for lanes,
 * which is what keeps this tractable: a day view lays out the handful of
 * events actually on screen, not the whole account.
 *
 * Items are processed in ascending rank, so lower-ranked items claim the
 * lanes nearest the base and higher-ranked ones are pushed away from it.
 *
 * Each item's lane stays taken until its label ends (`labelMs`), so a long
 * name never runs into the next name in its lane, plus `gapMs` so two
 * labels that would merely touch are kept apart -- the rule that text
 * must never overlap other text. Across lanes, text is kept apart by the
 * lane size (see `laneSizeFor`).
 */
export function assignLanes<T extends Placeable>(
  items: T[],
  viewEndMs: number,
  gapMs = 0
): Placement<T>[] {
  const sorted = [...items].sort((a, b) => {
    if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1;
    // Ranks are unique by construction, but fall back to id so layout is
    // deterministic even if duplicates ever appear in stored data.
    return a.id < b.id ? -1 : 1;
  });

  // laneEnds[i] is the time at which lane i becomes free again.
  const laneEnds: number[] = [];
  const placements: Placement<T>[] = [];

  for (const item of sorted) {
    const effectiveEnd = occupiedUntil(item, viewEndMs, gapMs);

    let lane = laneEnds.findIndex((freeAt) => freeAt <= item.startMs);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(effectiveEnd);
    } else {
      laneEnds[lane] = effectiveEnd;
    }

    placements.push({ item, lane });
  }

  return placements;
}

/** How many lanes a set of placements needs -- what the stack axis must
 * scroll through when it exceeds the viewport. */
export function laneCount<T extends Placeable>(placements: Placement<T>[]): number {
  return placements.reduce((max, p) => Math.max(max, p.lane + 1), 0);
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** A label's box in px: `along` the time axis (where it competes with the
 * next label in its lane) and `across` it (where it competes with the
 * labels in neighbouring lanes). */
export interface LabelSize {
  along: number;
  across: number;
}

/**
 * A deliberately generous guess at a label's size, used until the real
 * label has been rendered and measured (and always in jsdom, which has no
 * layout). Mirrors `.event-modal-label`: 0.8rem text, 0.15rem/0.35rem
 * padding, an optional star, check mark and due sign. Generous so the first frame errs towards
 * spare room rather than overlap.
 */
export function estimateLabelSize(
  title: string | undefined,
  important: boolean,
  rootFontPx: number,
  done = false,
  due = false
): LabelSize {
  const em = 0.8 * rootFontPx;
  const text = title?.trim() ?? "";
  // 0.62em is wider than the average glyph of common UI fonts; bold is
  // wider still. An untitled event shows a 1em square instead.
  const textEm = text ? [...text].length * (important ? 0.68 : 0.62) : 1;
  // The star, the check mark, the due sign, and their margins.
  const starEm = (important ? 1.25 : 0) + (done ? 1.25 : 0) + (due ? 1.25 : 0);
  // The label's padding is 0.15rem one way and 0.35rem the other, and
  // vertical layouts set the text sideways, swapping them. Both directions
  // allow for the larger.
  const padding = 0.7 * rootFontPx;
  return {
    along: Math.ceil((textEm + starEm) * em + padding),
    across: Math.ceil(1.3 * em + padding),
  };
}

/**
 * The lane size: at least `minimum`, and never less than the thickest
 * label, so labels in neighbouring lanes are always at least one full
 * label (a text-height plus padding) apart and can't overlap -- including
 * when the user has enlarged the text.
 */
export function laneSizeFor(labelThicknesses: Iterable<number>, minimum: number): number {
  let size = minimum;
  for (const thickness of labelThicknesses) {
    if (Number.isFinite(thickness)) size = Math.max(size, Math.ceil(thickness));
  }
  return size;
}

// ---------------------------------------------------------------------------
// Stack-axis overflow
// ---------------------------------------------------------------------------
//
// When more lanes are stacked than fit, the stack axis scrolls. Positions
// along it are measured as an *offset from the base*: 0 means the base
// edge is in view, whichever physical edge the base is. That keeps the
// view anchored to the base as lanes come and go, and lets one rule cover
// all four layouts.

/** The scroll state of the timeline's viewport, as the DOM reports it. */
export interface ScrollBox {
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  scrollWidth: number;
  clientHeight: number;
  clientWidth: number;
}

function maxScroll(base: BaseEdge, box: Omit<ScrollBox, "scrollTop" | "scrollLeft">): number {
  return base === "top" || base === "bottom"
    ? Math.max(0, box.scrollHeight - box.clientHeight)
    : Math.max(0, box.scrollWidth - box.clientWidth);
}

/** How far the view is scrolled away from the base, in px. */
export function stackOffsetFromScroll(base: BaseEdge, box: ScrollBox): number {
  const max = maxScroll(base, box);
  switch (base) {
    case "top":
      return box.scrollTop;
    case "bottom":
      return Math.max(0, max - box.scrollTop);
    case "left":
      return box.scrollLeft;
    case "right":
      return Math.max(0, max - box.scrollLeft);
  }
}

/** The scroll position that puts the view `offset` px away from the base,
 * clamped to what the content allows. */
export function scrollForStackOffset(
  base: BaseEdge,
  offset: number,
  box: Omit<ScrollBox, "scrollTop" | "scrollLeft">
): { top: number } | { left: number } {
  const max = maxScroll(base, box);
  const clamped = Math.min(max, Math.max(0, offset));
  switch (base) {
    case "top":
      return { top: clamped };
    case "bottom":
      return { top: max - clamped };
    case "left":
      return { left: clamped };
    case "right":
      return { left: max - clamped };
  }
}

export interface StackOverflow {
  /** Events (wholly or partly) hidden between the view and the base. */
  towardBase: number;
  /** Events (wholly or partly) hidden beyond the view, away from the base. */
  beyond: number;
}

/**
 * How many events lie outside the visible part of the stack axis, on each
 * side. `lanes` holds each event's lane; `offset` is the distance scrolled
 * away from the base. A lane only partly in view counts as hidden, since
 * its name may be cut off. Half a pixel of slack absorbs sub-pixel scroll
 * positions.
 */
export function stackOverflow(
  lanes: Iterable<number>,
  laneSize: number,
  visibleSize: number,
  offset: number
): StackOverflow {
  const slack = 0.5;
  const result: StackOverflow = { towardBase: 0, beyond: 0 };
  for (const lane of lanes) {
    const near = lane * laneSize;
    if (near < offset - slack) result.towardBase++;
    else if (near + laneSize > offset + visibleSize + slack) result.beyond++;
  }
  return result;
}

/** Room a name needs before the end of the view to be noticed there, in
 * px: a few letters. */
const NOTICEABLE_NAME_PX = 28;

/**
 * Whether a laid-out event's name can be seen: enough of it before the end
 * of the view, and its lane inside the visible part of the stack.
 */
export function nameInView(
  placed: { startMs: number; labelMs: number; lane: number },
  viewEndMs: number,
  msPerPx: number,
  stack: { laneSize: number; visibleSize: number; offset: number }
): boolean {
  const { towardBase, beyond } = stackOverflow([placed.lane], stack.laneSize, stack.visibleSize, stack.offset);
  const needed = Math.min(placed.labelMs, NOTICEABLE_NAME_PX * msPerPx);
  return towardBase + beyond === 0 && placed.startMs + needed <= viewEndMs;
}

const OPPOSITE_EDGE: Record<BaseEdge, BaseEdge> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

/** The physical edge on each side of the stack: the base, and the one
 * opposite it where higher lanes run off. */
export function stackSides(base: BaseEdge): { towardBase: BaseEdge; beyond: BaseEdge } {
  return { towardBase: base, beyond: OPPOSITE_EDGE[base] };
}
