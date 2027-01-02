import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import {
  TIME_SCALES,
  DEFAULT_SCALE_INDEX,
  validBases,
  timeFraction,
  rectFor,
  assignLanes,
  laneCount,
  estimateLabelSize,
  laneSizeFor,
  fillToBase,
  occurrenceShape,
  seriesEndMs,
  stackOffsetFromScroll,
  scrollForStackOffset,
  stackOverflow,
  nameInView,
  stackSides,
  snapToScale,
  type BaseEdge,
  type LabelSize,
  type ScrollBox,
  type Orientation,
  type Viewport,
} from "../lib/timeline.js";
import { describeRecurrence, expandOccurrences, startingUnderPointer, weekdaysOf, type Occurrence } from "../lib/recurrence.js";
import type { DoneLookup } from "../lib/checkoffs.js";
import { hasExtraTimes, movingOccurrence, timesPerDay } from "../lib/seriesTimes.js";
import { gridLines, type GridView } from "../lib/timelineGrid.js";
import { TimelineGrid } from "./TimelineGrid.js";
import { TimeColumns } from "./TimeColumns.js";
import { TimelineLabels } from "./TimelineLabels.js";
import { TimelineNames, lineAt } from "./TimelineNames.js";
import { placeNames, type NamePlacement } from "../lib/timelineNames.js";
import { inTimeOrder, rolodexRows, wheelSteps, type RolodexEntry, type WheelSum } from "../lib/rolodex.js";
import { loadLayout, saveLayout } from "../lib/timelineLayout.js";
import { motionAllowed } from "../lib/motion.js";
import { useRolodex } from "../hooks/useRolodex.js";
import { useZoom } from "../hooks/useZoom.js";
import { rankAtEnd } from "../lib/fractionalRank.js";
import {
  timeDeltaFromDrag,
  laneFromPointer,
  resizeEvent,
  moveEvent,
  rankForLane,
  keyboardAdjustment,
  isClick,
  keyboardStepMs,
  roundToZoom,
  timeAtPoint,
  rankStep,
  panToKeepInView,
  timeAxisSize,
  timeAxisKeys,
  stackAxisKeys,
  applyTimelineChange,
  changedFields,
  timelineFields,
  occurrenceTimes,
  type ResizeEdge,
  type ResizeResult,
  type KeyboardAdjustment,
  type TimelineChange,
} from "../lib/timelineInteraction.js";
import type { EventContent } from "@schedule-app/shared";
import { changesToSave, deadlineOf, deadlineText, dueDaysLater, nearestDueDay, type TimelineItem } from "../lib/deadline.js";
import { dueMarks, isOverBefore } from "../lib/dueMarks.js";

/** The smallest lane size. Lanes grow past it when the text is larger
 * (see `laneSizeFor`). */
const MIN_LANE_SIZE = 28;
const DAY_MS = 86_400_000;
/** Space kept between the end of one label and the next label in the
 * same lane, so two names never run together even when they'd only
 * touch. */
const LABEL_GAP_PX = 8;
/** In vertical layouts names are beside the events, so lanes only have to
 * be wide enough to click, tap and drag, and so does the shortest event
 * along time. 24px is the least WCAG 2.5.8 asks for. */
const MIN_TARGET_PX = 24;
const TARGET_GAP_PX = 2;
/** Names beside a vertical timeline: one line each, and never more than
 * about half the width. */
const NAME_HEIGHT_REM = 1.6;
const NAMES_WIDTH_REM = 17;
const NAMES_WIDTH_SHARE = 0.55;
/** The names move away from the base by this many lanes at once, so that
 * they don't jump for every lane that comes or goes. */
const NAMES_LANE_STEP = 4;
/** No gridline's label is longer than this. */
const LONGEST_LABEL_REM = 10;
/** Keyboard nudges are saved once the keys go quiet for this long, so
 * holding an arrow down is one encrypted write rather than dozens. */
const KEYBOARD_COMMIT_DELAY_MS = 500;
/** How long a scroll button's destination is trusted over the view's
 * current position (see `scrollStack`). */
const SCROLL_TARGET_TTL_MS = 1000;

/** Where events hidden past an edge of the stack are, in words, and the
 * name of the button that scrolls to them. */
const SIDE_WORDS: Record<BaseEdge, { where: string; scroll: string }> = {
  top: { where: "above", scroll: "Scroll up" },
  bottom: { where: "below", scroll: "Scroll down" },
  left: { where: "to the left", scroll: "Scroll left" },
  right: { where: "to the right", scroll: "Scroll right" },
};

/** What the rest of the page can ask of the timeline. */
export interface TimelineHandle {
  /** Whether an event's name can be seen in the current view. */
  isInView: (eventId: string) => boolean;
  /** Moves the view to `at`, a start of the event, and focuses it. */
  show: (eventId: string, at: Date) => void;
}

interface TimelineProps {
  ref?: Ref<TimelineHandle>;
  events: TimelineItem[];
  /** What is done stays where it is, and looks it. */
  isDone?: DoneLookup;
  /** Done or dismissed: nothing is due any more. */
  isSettled?: DoneLookup;
  /** Opens an event. `occurrenceStart` is the occurrence whose label was
   * clicked, so per-occurrence actions act on the right one. */
  onEditEvent: (eventId: string, origin: DOMRect | null, occurrenceStart: Date) => void;
  /** Applies a change to an event. Kept as a callback so the timeline
   * stays presentational and the owner decides how to persist. */
  onChangeEvent?: (eventId: string, changes: Partial<EventContent>) => Promise<unknown> | void;
  /** Starts a new event at a time picked on the timeline. */
  onNewEvent?: (start: Date) => void;
}

/** A name in the rolodex: one start in view. */
interface ListedName extends RolodexEntry {
  event: TimelineItem;
  occurrence: Occurrence;
  lane: number;
}

/** A press on the names while they are a rolodex. */
interface ListPress {
  startX: number;
  startY: number;
  /** How far the list has followed. */
  doneY: number;
  pointerType: string;
  moved: boolean;
  /** Whether it stopped the list on its way. */
  stopped: boolean;
}

const NO_NAMES: ListedName[] = [];

/** How near the right edge a click opens the time columns. */
const EDGE_PX = 44;

type DragMode = { kind: "resize"; edge: ResizeEdge } | { kind: "move" };

interface DragState {
  eventId: string;
  /** The moved occurrence being dragged on its own (its recurrenceId), or
   * null when the drag changes the whole series. */
  occurrence: Date | null;
  mode: DragMode;
  startX: number;
  startY: number;
  pointerType: string;
  /** Moved further than a click may. Until then nothing changes. */
  moved: boolean;
  /** From the pointer to the middle of the event's lane, in px: a name
   * beside a vertical timeline isn't in the lane it is dragged from. */
  laneShift: number;
  original: TimelineChange;
  /** The series as it was when picked up, and which of its occurrences was,
   * which is the one that stays under the pointer. Null when the drag
   * changes one occurrence, and for a series with several times of day,
   * whose changes say so themselves (TimelineChange.grabbed). */
  picked: { series: TimelineItem; occurrence: Date } | null;
  /** Preview of the change, applied visually before it is saved so the
   * drag feels immediate rather than waiting on a round trip. */
  preview: TimelineChange | null;
}

/** Keyboard changes not yet saved. Shown exactly like a drag preview. */
interface Nudge {
  eventId: string;
  /** As in DragState: a moved occurrence on its own, or the series. */
  occurrence: Date | null;
  original: TimelineChange;
  preview: TimelineChange;
  name: string;
}

/** What the arrow keys change: an event, or one moved occurrence of it. */
interface KeyTarget {
  eventId: string;
  occurrence: Date | null;
  /** In a series with several times of day, the occurrence whose time the
   * keys change, by the start the series gives it now. */
  grabbed?: Date;
}

/** A change sent to the server but not yet confirmed. It stays on screen
 * until the save lands so the event doesn't flick back. Kept as the
 * fields it changes from the saved event, so later changes are applied
 * on top of it (applyTimelineChange composes) rather than merged with it:
 * a series move remaps occurrence moves, so their order matters. */
interface Saving {
  fields: Partial<EventContent>;
  token: object;
}

/** The last change made on the timeline, which Undo puts back. One level:
 * each new change replaces it, and undoing clears it. */
interface UndoEntry {
  eventId: string;
  /** As in DragState: a moved occurrence on its own, or the series. */
  occurrence: Date | null;
  /** What the change replaced, for the fields it changed. */
  before: Partial<EventContent>;
  /** Every timeline field as the change left them, so undo can tell
   * whether anything has changed them since (another device, the editor
   * adding a skip keyed to the moved series' times) -- then it does
   * nothing rather than overwrite that or strand it. */
  after: Partial<EventContent>;
}

/** Whether `event` still has every field exactly as `fields` set it.
 * Compared as JSON: recurrence and overrides are plain data that come
 * back from decryption as fresh objects. */
function hasFields(event: Partial<EventContent>, fields: Partial<EventContent>): boolean {
  return Object.entries(fields).every(
    ([key, value]) =>
      JSON.stringify((event as Record<string, unknown>)[key]) === JSON.stringify(value)
  );
}

/** Ctrl+Z (Cmd+Z on Apple), without Shift or Alt: no redo. The physical
 * key counts too, so it works on non-Latin layouts (where `key` is e.g.
 * "я"), as browsers' own undo does. */
function isUndoKey(e: React.KeyboardEvent): boolean {
  return (
    (e.key === "z" || e.key === "Z" || e.code === "KeyZ") &&
    (e.ctrlKey || e.metaKey) &&
    !e.shiftKey &&
    !e.altKey
  );
}

/** Text fields keep their own undo. */
function editsText(target: EventTarget): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}

/** An event including any change still being saved. */
function withInFlight<T extends TimelineItem>(event: T, saving: ReadonlyMap<string, Saving>): T {
  const inFlight = saving.get(event.id)?.fields;
  return inFlight ? { ...event, ...inFlight } : event;
}

/** What a change applies to, in words, for labels and announcements:
 * the event, or one moved occurrence of it. */
function targetName(event: TimelineItem, occurrence: Date | null): string {
  const title = event.title?.trim() || "untitled event";
  return occurrence ? `this occurrence of ${title}` : title;
}

/** What a drag or nudge of `grabbed` starts from in a series with several
 * times of day: that occurrence's own times. */
function grabbing(series: TimelineItem, grabbed: Date): TimelineChange {
  return { ...occurrenceTimes({ ...series, occurrenceOverrides: undefined }, grabbed), grabbed: grabbed.toISOString() };
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** An hourglass. Drawn, as not every font has one. */
const DueIcon = () => (
  <svg className="due-mark" viewBox="0 0 10 12" aria-hidden="true">
    <path d="M0 0H10V1.6H9.2C9.2 4 7.3 5.2 6.2 6C7.3 6.8 9.2 8 9.2 10.4H10V12H0V10.4H.8C.8 8 2.7 6.8 3.8 6C2.7 5.2.8 4 .8 1.6H0Z" />
  </svg>
);

const NOTHING_DONE: DoneLookup = () => false;

/** Labels showing the same thing measure the same, so sizes are keyed by
 * what the label renders (the title as stored, or the untitled square)
 * rather than by event. */
function labelKey(event: { title?: string; important?: boolean; due?: string }, done: boolean): string {
  return `${done ? "+" : ""}${event.due ? "@" : ""}${event.important ? "!" : "-"}${event.title?.trim() ? event.title : ""}`;
}

/** The room for a check mark on an occurrence without a name. */
const DONE_MARK_PX = 18;

/** The least room from one occurrence to the next for marking when each is
 * due. The mark itself is about
 * DUE_MARK_REM wide, before the moment. */
const DUE_GAP_PX = 32;
const DUE_MARK_REM = 0.9;

/** Measured label sizes kept across pans and zooms, so a label coming
 * back into view is laid out at its real size straight away. Bounded:
 * the oldest entries go first. */
const MAX_MEASURED_LABELS = 500;

function rootFontPx(): number {
  if (typeof document === "undefined") return 16;
  const px = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(px) && px > 0 ? px : 16;
}

const KEY_NAMES: Record<string, string> = {
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
};

export function Timeline({ ref, events, isDone = NOTHING_DONE, isSettled = isDone, onEditEvent, onChangeEvent, onNewEvent }: TimelineProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [showLayoutOptions, setShowLayoutOptions] = useState(false);
  // Panning by dragging the background, distinct from dragging an event.
  const [pan, setPan] = useState<{ startX: number; startY: number; startCentre: number } | null>(
    null
  );
  const stackRef = useRef<HTMLDivElement>(null);
  /** The last press on an event became a drag, so its click isn't one. */
  const draggedRef = useRef(false);
  /** The event whose name has focus, which always gets room. */
  const [focusedName, setFocusedName] = useState<string | null>(null);
  /** The press on an empty spot, until its click: a click unless it moved
   * too far. */
  const pressRef = useRef<{ pointerType: string; moved: boolean } | null>(null);
  const [orientation, setOrientation] = useState(loadLayout);
  const chooseLayout = (layout: Orientation) => {
    setOrientation(layout);
    saveLayout(layout);
  };
  const { spanSeconds, targetSeconds, zoomBy, zoomSmoothlyBy } = useZoom(
    TIME_SCALES[DEFAULT_SCALE_INDEX]!.seconds
  );
  const [centre, setCentre] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 800, height: 320 });
  const [nudge, setNudge] = useState<Nudge | null>(null);
  // The latest nudge and save callback, for the debounce timer, blur and
  // unmount, which would otherwise see a stale render's values.
  const nudgeRef = useRef<Nudge | null>(null);
  /** What the arrow keys change while an event's label keeps focus: set by
   * the first press, cleared on blur. Kept across saves so a moved
   * occurrence nudged past a sibling (which then carries the label) is
   * still the one that moves. */
  const keyTargetRef = useRef<KeyTarget | null>(null);
  // Mirrored in state for the label's key help, which describes it.
  const [keyTarget, setKeyTarget] = useState<KeyTarget | null>(null);
  const [saving, setSaving] = useState<ReadonlyMap<string, Saving>>(new Map());
  const savingRef = useRef<ReadonlyMap<string, Saving>>(saving);
  // Saves run one at a time, so an older write can never land after a
  // newer one for the same event.
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChangeEvent);
  onChangeRef.current = onChangeEvent;
  const [announcement, setAnnouncement] = useState("");
  const undoRef = useRef<UndoEntry | null>(null);
  const [undo, setUndo] = useState<UndoEntry | null>(null);
  /** The Undo button appears with the first change and then stays,
   * disabled rather than removed when there's nothing to undo, so pressing
   * it doesn't drop keyboard focus. */
  const [undoShown, setUndoShown] = useState(false);
  /** Said on screen when the last change made two times of day one. */
  const [mergedNote, setMergedNote] = useState("");
  const keysHelpId = useId();
  const newEventHelpId = useId();
  const movedKeysHelpId = useId();
  const momentHelpId = useId();
  const continuousHelpId = useId();
  const dueKeysHelpId = useId();
  /** Labels' measured sizes, by `labelKey`. Labels not measured yet (not
   * rendered yet, or no layout, as in jsdom) use an estimate. */
  const [measuredLabels, setMeasuredLabels] = useState<ReadonlyMap<string, LabelSize>>(new Map());
  /** The root font size, for estimates. Re-read whenever labels are
   * measured, so it follows the user's text size. */
  const [fontPx, setFontPx] = useState(rootFontPx);
  /** How far the stack axis is scrolled away from the base, in px (see
   * `stackOffsetFromScroll`). The ref is always exact and is what the view
   * is re-anchored to; the state only changes when that changes which
   * events are hidden, so scrolling doesn't re-render every frame. */
  const stackOffsetRef = useRef(0);
  const [stackOffset, setStackOffset] = useState(0);
  /** Where a scroll button last sent the view, while it is still getting
   * there, so a second press during a smooth scroll goes a page further
   * rather than a page from wherever the animation had reached. */
  const scrollTargetRef = useRef<{ offset: number; at: number } | null>(null);
  /** The native scrollbar's thickness, so the edge cues don't cover it. */
  const [scrollbarGutter, setScrollbarGutter] = useState(0);
  const canvasRef = useRef<HTMLDivElement>(null);

  // The present indicator has to actually move, so tick it. One second is
  // enough for a day view and cheap; finer zooms would want faster.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = () => {
      // Ignore zero measurements. They occur before layout settles (and
      // always in jsdom), and a zero width would make every drag compute a
      // zero time delta, silently disabling panning and resizing.
      if (element.clientWidth > 0 && element.clientHeight > 0) {
        setViewportSize({ width: element.clientWidth, height: element.clientHeight });
      }
    };
    update();
    // ResizeObserver is absent in jsdom; the initial measurement still runs.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Save anything still pending if the timeline goes away mid-nudge.
  useEffect(() => () => commitNudge(), []);

  const viewStart = useMemo(() => new Date(centre - (spanSeconds * 1000) / 2), [centre, spanSeconds]);
  const viewEnd = useMemo(() => new Date(centre + (spanSeconds * 1000) / 2), [centre, spanSeconds]);

  /**
   * Occurrences are grouped into one entry per event, so every repeat of a
   * series shares a single lane rather than each occurrence competing for
   * its own. A daily standup is one row, not thirty. Non-repeating events
   * are simply series of one, which keeps a single rendering path.
   */
  // Label sizes are in px; lane assignment works in time. The time axis is
  // the viewport's width or height depending on the layout.
  const msPerPx =
    (spanSeconds * 1000) /
    Math.max(1, timeAxisSize(orientation, { ...viewportSize, laneSize: MIN_LANE_SIZE }));
  const vertical = orientation.axis === "vertical";
  const labelGapMs = (vertical ? TARGET_GAP_PX : LABEL_GAP_PX) * msPerPx;
  const labelSize = (event: TimelineItem, done: boolean): LabelSize =>
    measuredLabels.get(labelKey(event, done)) ??
    estimateLabelSize(event.title, Boolean(event.important), fontPx, done, Boolean(event.due));

  const placements = useMemo(() => {
    const withPreview = events.map((saved) => {
      const base = withInFlight(saved, saving);
      const active =
        drag?.preview && drag.eventId === saved.id
          ? { preview: drag.preview, occurrence: drag.occurrence }
          : nudge && nudge.eventId === saved.id
            ? nudge
            : null;
      return active ? applyTimelineChange(base, active.preview, active.occurrence) : base;
    });

    const knownRanks = withPreview.map((e) => e.rank).filter((r): r is string => Boolean(r));
    let fallbackSeed = knownRanks;

    const series = withPreview
      .map((event) => {
        let rank = event.rank;
        if (!rank) {
          rank = rankAtEnd(fallbackSeed);
          fallbackSeed = [...fallbackSeed, rank];
        }
        const inView = expandOccurrences(event, viewStart, viewEnd);
        const due = dueMarks(event, inView, viewStart, viewEnd, DUE_GAP_PX * msPerPx, isSettled);
        // What started earlier and is due in view has its name where the view
        // begins, like what is going on then.
        const earlier = due.find(({ occurrence }) => !inView.includes(occurrence))?.occurrence;
        const occurrences = earlier && !(inView[0] && inView[0].start < viewStart) ? [earlier, ...inView] : inView;
        if (occurrences.length === 0) return null;

        // The series occupies its lane from its first visible occurrence
        // to its last, so nothing else can be laid into the gaps between
        // repeats and break the single-row rule. An occurrence already in
        // progress is drawn (and labelled) from the view's start, so that
        // is where it begins competing for room.
        const startMs = Math.max(
          viewStart.getTime(),
          Math.min(...occurrences.map((o) => o.start.getTime()))
        );
        // A moment ends where it starts; a continuous item runs on to the
        // edge of the view.
        const lastEndMs = seriesEndMs(occurrences, event.continuous);
        const endMs = lastEndMs === null ? null : Math.max(lastEndMs, ...due.map((mark) => mark.due.getTime()));

        // The name sits on the first visible occurrence, from `startMs`. In
        // a vertical layout it is beside the timeline, and only the event
        // itself needs room.
        const label = vertical ? { along: MIN_TARGET_PX, across: MIN_TARGET_PX } : labelSize(event, isDone(event, occurrences[0]!.recurrenceId));
        const labelMs = label.along * msPerPx;
        // The name of a deadline is before it, so that at the end of a day it
        // is in that day. With no room there it begins where the view does.
        const from = event.due && !vertical ? Math.max(viewStart.getTime(), startMs - labelMs) : startMs;
        const labelShift = event.due && !vertical ? (from + labelMs - startMs) / msPerPx : 0;
        // A mark that would be under the name has the name after it.
        const first = occurrences[0]!.recurrenceId.getTime();
        const ownDue = vertical ? undefined : due.find((mark) => mark.occurrence.recurrenceId.getTime() === first);
        const dueMs = ownDue ? ownDue.due.getTime() - startMs : Infinity;
        const nameAfterMs = dueMs < labelMs + DUE_MARK_REM * fontPx * msPerPx ? dueMs + 3 * msPerPx : 0;
        return {
          id: event.id,
          event,
          occurrences,
          due,
          startMs: from,
          endMs,
          rank: rank!,
          labelMs: labelMs + nameAfterMs,
          label,
          labelShift: nameAfterMs > 0 ? -nameAfterMs / msPerPx : labelShift,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    return assignLanes(series, viewEnd.getTime(), labelGapMs);
    // labelSize derives from measuredLabels and fontPx; labelGapMs from
    // msPerPx.
  }, [events, drag, nudge, saving, viewStart, viewEnd, msPerPx, vertical, measuredLabels, fontPx, isDone, isSettled]);

  /**
   * Measures the rendered labels after layout, so lane assignment uses
   * real sizes rather than estimates. Sizes depend only on what a label
   * shows, never on where it is laid out, so this settles after one extra
   * render. Reading sizes forces the browser to lay out, so it runs when
   * the set of labels on screen or the layout axis changes -- not on every
   * drag frame or clock tick -- and otherwise only when a label actually
   * changes size (the user enlarging the text, a font loading).
   */
  const renderedLabels = placements.map((p) => labelKey(p.item.event, isDone(p.item.event, p.item.occurrences[0]!.recurrenceId))).sort().join("\n");
  useLayoutEffect(() => {
    const container = stackRef.current;
    if (!container) return;
    const labels = Array.from(container.querySelectorAll<HTMLElement>("[data-label-key]"));

    const measure = () => {
      setFontPx((previous) => {
        const current = rootFontPx();
        return current === previous ? previous : current;
      });
      // Names beside a vertical timeline have a set size.
      if (vertical) return;
      const measured = new Map<string, LabelSize>();
      for (const label of labels) {
        const box = label.getBoundingClientRect();
        // No layout (jsdom), or not displayed: keep the estimate.
        if (box.width <= 0 || box.height <= 0) continue;
        measured.set(label.dataset.labelKey!, { along: Math.ceil(box.width), across: Math.ceil(box.height) });
      }
      setMeasuredLabels((previous) => {
        const changed = [...measured].some(([key, size]) => {
          const old = previous.get(key);
          return !old || old.along !== size.along || old.across !== size.across;
        });
        if (!changed) return previous;
        const next = new Map(previous);
        for (const [key, size] of measured) {
          // Re-inserting moves the key to the newest end.
          next.delete(key);
          next.set(key, size);
        }
        for (const key of next.keys()) {
          if (next.size <= MAX_MEASURED_LABELS) break;
          next.delete(key);
        }
        return next;
      });
    };

    measure();
    // ResizeObserver is absent in jsdom; the measurement above still runs.
    if (typeof ResizeObserver === "undefined") return;
    // It also reports each label once on observing; harmless, since an
    // unchanged measurement changes no state.
    const observer = new ResizeObserver(measure);
    for (const label of labels) observer.observe(label);
    return () => observer.disconnect();
  }, [renderedLabels, orientation.axis]);

  const timeAxisPx = orientation.axis === "horizontal" ? viewportSize.width : viewportSize.height;
  const gridView = useMemo(
    (): GridView => ({
      startMs: viewStart.getTime(),
      endMs: viewEnd.getTime(),
      lengthPx: timeAxisPx,
      direction: orientation.direction,
      timeZone: Temporal.Now.timeZoneId(),
      beforePx: LONGEST_LABEL_REM * fontPx,
    }),
    [viewStart, viewEnd, timeAxisPx, orientation.direction, fontPx]
  );
  const grid = useMemo(() => gridLines(gridView), [gridView]);

  const columnsId = useId();
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [nearEdge, setNearEdge] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const framePointerRef = useRef("");
  /** Whether a mouse is where a click opens the time columns. A finger can't
   * be shown that beforehand, so for that there is only the button. */
  const opensColumns = (e: React.MouseEvent, pointerType: string): boolean => {
    if (!vertical || columnsOpen || pointerType !== "mouse" || !frameRef.current) return false;
    const { right } = frameRef.current.getBoundingClientRect();
    return e.clientX >= right - EDGE_PX && e.clientX < right;
  };

  const nameHeight = NAME_HEIGHT_REM * fontPx;
  const inUse = drag?.eventId ?? focusedName;
  const names = useMemo(
    () =>
      vertical
        ? placeNames(
            placements.map(({ item }) => ({
              id: item.id,
              recurrenceId: item.occurrences[0]!.recurrenceId,
              startMs: item.occurrences[0]!.start.getTime(),
              rank: item.rank,
            })),
            {
              startMs: viewStart.getTime(),
              endMs: viewEnd.getTime(),
              lengthPx: viewportSize.height,
              direction: orientation.direction,
            },
            nameHeight,
            inUse
          )
        : null,
    [vertical, placements, viewStart, viewEnd, viewportSize.height, orientation.direction, nameHeight, inUse]
  );

  /** The name with focus. Its event's start back then tells how far a series
   * has moved since, so that its names stay the same ones. With several times
   * of day only one of them moves: `at` is where that is now. */
  const [focusedAt, setFocusedAt] = useState<{ eventId: string; key: string; startMs: number; at?: number } | null>(null);
  const listed = useMemo(() => {
    if (!vertical) return NO_NAMES;
    return inTimeOrder(
      placements.flatMap(({ item, lane }) => {
        const { event } = item;
        const focused = focusedAt?.eventId === event.id ? focusedAt : null;
        const since = focused && focused.at === undefined ? new Date(event.startTime).getTime() - focused.startMs : 0;
        const keyAt = (which: number): string => {
          if (focused?.at === which) return focused.key;
          const key = `${event.id}@${which - since}`;
          // Another one can be where the moved one was.
          return focused?.at !== undefined && key === focused.key ? `${key}'` : key;
        };
        return item.occurrences
          .filter(({ start }) => start >= viewStart && start <= viewEnd)
          .map((occurrence): ListedName => {
            const which = occurrence.recurrenceId.getTime();
            const key = !event.recurrence
              ? event.id
              : occurrence.moved
                ? `${event.id}!${which}`
                : keyAt(which);
            return { key, startMs: occurrence.start.getTime(), event, occurrence, lane };
          });
      })
    );
  }, [vertical, placements, viewStart, viewEnd, focusedAt]);
  const rolodex = useRolodex(listed, centre, setCentre);
  /** Moves the view somewhere else than the rolodex was going. */
  const moveView = (next: number | ((centre: number) => number)) => {
    rolodex.stop();
    setCentre(next);
  };
  const listPressRef = useRef<ListPress | null>(null);
  const [overNames, setOverNames] = useState(false);
  /** The names that Tab goes to: those in view when focus came in. The list
   * can go on for ever, so with all of them there would be no way out. */
  const [tabbable, setTabbable] = useState<ReadonlySet<string> | null>(null);
  /** Whether the names are a rolodex: when they don't all fit. Once they are,
   * they stay it for as long as someone is using them or moving the view. */
  const [crowded, setCrowded] = useState(false);
  const inHand = !rolodex.resting || overNames || tabbable !== null || pan !== null || drag !== null;
  // Counted by start, as a repeating event has a name for each of its own.
  const alreadyGoing = placements.filter(({ item }) => item.occurrences[0]!.start < viewStart).length;
  const allFit = (listed.length + alreadyGoing) * nameHeight <= viewportSize.height;
  const crowdedNow = listed.length > 0 && (!allFit || (crowded && inHand));
  if (crowdedNow !== crowded) setCrowded(crowdedNow);

  const rolodexNames = useMemo(() => {
    if (!crowdedNow) return null;
    const length = viewportSize.height;
    const view = { startMs: viewStart.getTime(), endMs: viewEnd.getTime(), direction: orientation.direction };
    // What is in progress keeps to the past edge, and leaves at least one
    // line for an earlier name.
    const lines = Math.max(1, Math.floor((length - nameHeight) / 2 / nameHeight) - 1);
    const inProgress = placements.filter(({ item }) => item.occurrences[0]!.start < viewStart);
    const edge = placeNames(
      inProgress.map(({ item }) => ({
        id: item.id,
        recurrenceId: item.occurrences[0]!.recurrenceId,
        startMs: item.occurrences[0]!.start.getTime(),
        rank: item.rank,
      })),
      { ...view, lengthPx: lines * nameHeight },
      nameHeight,
      inUse
    );
    const down = orientation.direction === "forward" ? 0 : length - lines * nameHeight;
    const rows = rolodexRows(
      listed,
      rolodex.index,
      { ...view, lengthPx: length, takenPx: edge.placed.size * nameHeight },
      nameHeight
    );
    const placed = new Map<string, NamePlacement>();
    for (const [id, { top, startPx }] of edge.placed) placed.set(`~${id}`, { top: top + down, startPx: startPx + down });
    for (const { entry, top, startPx, shown } of rows) if (shown) placed.set(entry.key, { top, startPx });
    return { rows, inProgress: inTimeOrder(inProgress.map((p) => ({ ...p, key: `~${p.item.id}`, startMs: p.item.occurrences[0]!.start.getTime() }))), placed, leftOut: edge.leftOut };
  }, [crowdedNow, placements, listed, rolodex.index, viewStart, viewEnd, viewportSize.height, orientation.direction, nameHeight, inUse]);

  // A name that is drawn anew, because the names became a rolodex or stopped
  // being one, or because its event moved, keeps the focus. If the list was
  // moved away from it, the one in the middle has it once the list rests.
  useLayoutEffect(() => {
    if (!focusedAt || document.activeElement !== document.body) return;
    const label = findName(focusedAt.eventId, centre);
    if (label) label.focus({ preventScroll: true });
    else if (rolodexNames) {
      if (!rolodex.resting) return;
      stackRef.current?.querySelector<HTMLElement>(".timeline-names [aria-current]")?.focus({ preventScroll: true });
    } else {
      setFocusedAt(null);
      setTabbable(null);
    }
  });

  const eventOrder = useMemo(() => new Map(events.map((e, i) => [e.id, i])), [events]);

  const inEventOrder = useMemo(
    () => [...placements].sort((a, b) => (eventOrder.get(a.item.id) ?? 0) - (eventOrder.get(b.item.id) ?? 0)),
    [placements, eventOrder]
  );

  const lanes = laneCount(placements);
  // Every lane is at least as thick as the thickest label on screen, so
  // names in neighbouring lanes can't overlap.
  const laneSize = laneSizeFor(
    placements.map((p) => p.item.label.across),
    vertical ? MIN_TARGET_PX : MIN_LANE_SIZE
  );
  const stackExtent = lanes * laneSize;
  const namesWidth = vertical
    ? Math.round(Math.min(viewportSize.width * NAMES_WIDTH_SHARE, NAMES_WIDTH_REM * fontPx))
    : 0;
  /** The part of the stack axis that events can be seen in. */
  const stackAxisSize = vertical ? viewportSize.width - namesWidth : viewportSize.height;
  const overflowing = stackExtent > stackAxisSize;
  const namesOffset = overflowing
    ? stackAxisSize
    : Math.min(Math.ceil(Math.max(1, lanes) / NAMES_LANE_STEP) * NAMES_LANE_STEP * laneSize, stackAxisSize);
  const placedLanes = placements.map((p) => p.lane);
  const hidden = overflowing
    ? stackOverflow(placedLanes, laneSize, stackAxisSize, stackOffset)
    : { towardBase: 0, beyond: 0 };
  const sides = stackSides(orientation.base);
  // How many events don't fit, independent of the scroll position: what
  // is hidden when the view is at the base.
  const notFitting = overflowing ? stackOverflow(placedLanes, laneSize, stackAxisSize, 0).beyond : 0;

  const viewport: Viewport = {
    width: viewportSize.width,
    height: Math.max(viewportSize.height, orientation.axis === "horizontal" ? stackExtent : 0),
    laneSize,
  };
  if (orientation.axis === "vertical") {
    // Room at the end, so that the last lanes can scroll out from under the
    // names.
    viewport.width = Math.max(viewportSize.width, stackExtent + namesWidth);
  }

  /**
   * Keeps the view the same distance from the base whenever the stack's
   * size or the layout changes -- which also opens it *at* the base.
   * Without this, a base at the bottom (the default) or the right opened
   * at scroll position 0: the lanes furthest from the base, with the base
   * itself out of view.
   */
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    if (!overflowing) {
      stackOffsetRef.current = 0;
      setStackOffset(0);
      return;
    }
    const position = scrollForStackOffset(orientation.base, stackOffsetRef.current, element);
    if ("top" in position) element.scrollTop = position.top;
    else element.scrollLeft = position.left;
    const actual = stackOffsetFromScroll(orientation.base, element);
    stackOffsetRef.current = actual;
    setStackOffset(actual);
    // The scrollbar runs along the time axis's far side; clientLeft and
    // clientTop are the border widths.
    const gutter =
      orientation.axis === "horizontal"
        ? element.offsetWidth - element.clientWidth - 2 * element.clientLeft
        : element.offsetHeight - element.clientHeight - 2 * element.clientTop;
    setScrollbarGutter(Math.max(0, gutter));
  }, [overflowing, stackExtent, stackAxisSize, orientation.axis, orientation.base]);

  /** The name of an event. Of several, the one whose start is closest. */
  function findName(eventId: string, at: number): HTMLElement | undefined {
    const away = (name: HTMLElement) => Math.abs(Number(name.dataset.start) - at);
    return Array.from(stackRef.current?.querySelectorAll<HTMLElement>(".event-modal-label") ?? [])
      .filter((name) => name.dataset.eventId === eventId)
      .sort((a, b) => away(a) - away(b))[0];
  }

  /** The event to focus once the view has moved to it. */
  const [showing, setShowing] = useState<{ eventId: string; at: number } | null>(null);
  useLayoutEffect(() => {
    if (!showing) return;
    const label = findName(showing.eventId, showing.at);
    // Focusing also scrolls to it, in the stack and on the page.
    (label ?? containerRef.current)?.focus();
  }, [showing]);

  useImperativeHandle(ref, () => ({
    isInView: (eventId) => {
      const placed = placements.find((p) => p.item.id === eventId);
      if (rolodexNames) {
        const { rows, placed: at } = rolodexNames;
        return at.has(`~${eventId}`) || rows.some(({ entry, shown }) => shown && entry.event.id === eventId);
      }
      if (names) return names.placed.has(eventId) && placed!.item.occurrences[0]!.start <= viewEnd;
      return (
        placed !== undefined &&
        nameInView({ ...placed.item, lane: placed.lane }, viewEnd.getTime(), msPerPx, {
          laneSize,
          visibleSize: stackAxisSize,
          offset: stackOffsetRef.current,
        })
      );
    },
    show: (eventId, at) => {
      moveView(at.getTime());
      setShowing({ eventId, at: at.getTime() });
    },
  }));

  function handleScroll() {
    const element = containerRef.current;
    if (!element || !overflowing) return;
    const offset = stackOffsetFromScroll(orientation.base, element);
    stackOffsetRef.current = offset;
    const target = scrollTargetRef.current;
    if (target && Math.abs(target.offset - offset) < 1) scrollTargetRef.current = null;
    const after = stackOverflow(placedLanes, laneSize, stackAxisSize, offset);
    if (after.towardBase !== hidden.towardBase || after.beyond !== hidden.beyond) {
      setStackOffset(offset);
    }
  }

  /** Scrolls one view's worth toward the hidden events, less a lane, so
   * the last lane seen stays in view for context. */
  function scrollStack(toward: "base" | "beyond") {
    const element = containerRef.current;
    if (!element) return;
    const page = Math.max(laneSize, stackAxisSize - laneSize);
    // A smooth scroll still under way counts as having arrived; one that
    // was interrupted (by the user scrolling) stops counting after a
    // second.
    const pending = scrollTargetRef.current;
    const from =
      pending && Date.now() - pending.at < SCROLL_TARGET_TTL_MS
        ? pending.offset
        : stackOffsetRef.current;
    const position = scrollForStackOffset(
      orientation.base,
      from + (toward === "beyond" ? page : -page),
      element
    );
    // Clamped, so it is a place the view can actually reach.
    scrollTargetRef.current = {
      offset: stackOffsetFromScroll(orientation.base, {
        ...scrollBoxOf(element),
        scrollTop: "top" in position ? position.top : 0,
        scrollLeft: "left" in position ? position.left : 0,
      }),
      at: Date.now(),
    };
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof element.scrollTo === "function") {
      element.scrollTo({ ...position, behavior: reduceMotion ? "auto" : "smooth" });
    } else if ("top" in position) {
      element.scrollTop = position.top;
    } else {
      element.scrollLeft = position.left;
    }
  }

  const nowFraction = timeFraction(new Date(now), viewStart, viewEnd);
  // Named after where a zoom is heading, so it is announced once.
  const currentScale = snapToScale(targetSeconds);

  function beginDrag(
    e: React.PointerEvent,
    event: TimelineItem,
    mode: DragMode,
    { recurrenceId, moved }: Occurrence
  ) {
    if (!event.canEdit) return;
    e.preventDefault();
    e.stopPropagation();
    commitNudge();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    draggedRef.current = false;
    // A moved occurrence is changed on its own.
    const occurrence = moved ? recurrenceId : null;
    const lane = placements.find((p) => p.item.id === event.id)?.lane;
    const canvasLeft = canvasRef.current?.getBoundingClientRect().left;
    const laneShift =
      vertical && lane !== undefined && canvasLeft !== undefined
        ? rectFor(0, 0, lane, orientation, viewport).left + laneSize / 2 - (e.clientX - canvasLeft)
        : 0;
    // Build on any change still being saved, not the stale stored copy.
    const series = withInFlight(event, savingRef.current);
    const several = !moved && hasExtraTimes(series);
    const current = several ? grabbing(series, recurrenceId) : latestTimes(event, occurrence);
    setDrag({
      eventId: event.id,
      occurrence,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      pointerType: e.pointerType,
      moved: false,
      laneShift,
      original: current,
      picked: moved || several ? null : { series, occurrence: recurrenceId },
      preview: null,
    });
  }

  function beginPan(e: React.PointerEvent) {
    // Only the background pans; presses that land on an event are handled
    // by that event's own drag handlers.
    if (crowdedNow && (e.target as Element).closest(".timeline-names")) {
      beginListPress(e);
      return;
    }
    rolodex.stop();
    const background = (e.target as Element).classList;
    const empty = background.contains("timeline-canvas") || background.contains("timeline-names");
    if (e.target !== containerRef.current && !empty) return;
    // Of several fingers, none is a click.
    pressRef.current =
      !e.button && e.isPrimary && empty
        ? { pointerType: e.pointerType, moved: false }
        : null;
    setPan({ startX: e.clientX, startY: e.clientY, startCentre: centre });
  }

  /** A press on the names, or between them, while they are a rolodex. */
  function beginListPress(e: React.PointerEvent) {
    if (e.button || !e.isPrimary) return;
    commitNudge();
    const stopped = rolodex.stop();
    draggedRef.current = false;
    if ((e.target as Element).classList.contains("timeline-names")) {
      pressRef.current = { pointerType: e.pointerType, moved: false };
    }
    listPressRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      doneY: e.clientY,
      pointerType: e.pointerType,
      moved: false,
      stopped,
    };
  }

  function moveList(e: React.PointerEvent, press: ListPress) {
    if (!press.moved) {
      if (isClick(e.clientX - press.startX, e.clientY - press.startY, press.pointerType)) return;
      press.moved = true;
      draggedRef.current = true;
      if (pressRef.current) pressRef.current.moved = true;
      // The name under the pointer can go while it is dragged.
      stackRef.current?.setPointerCapture?.(e.pointerId);
    }
    const lines = (press.doneY - e.clientY) / nameHeight;
    const by = motionAllowed() ? lines : Math.trunc(lines);
    if (by === 0) return;
    press.doneY -= by * nameHeight;
    rolodex.moveBy(orientation.direction === "forward" ? by : -by);
  }

  function endListPress() {
    const press = listPressRef.current;
    listPressRef.current = null;
    // A press can also have stopped it between two names.
    if (press && (press.moved || press.stopped)) rolodex.settle();
  }

  /** A click on an empty spot starts a new event there. */
  function handleClick(e: React.MouseEvent) {
    const press = pressRef.current;
    pressRef.current = null;
    const canvas = canvasRef.current;
    if (!press || press.moved || !canvas) return;
    if (opensColumns(e, press.pointerType)) {
      setColumnsOpen(true);
      return;
    }
    const box = canvas.getBoundingClientRect();
    const at = timeAtPoint(
      e.clientX - box.left,
      e.clientY - box.top,
      orientation,
      viewport,
      viewStart.getTime(),
      spanSeconds * 1000
    );
    newEventAt(at);
  }

  function newEventAt(timeMs: number) {
    onNewEvent?.(roundToZoom(timeMs, spanSeconds * 1000, Temporal.Now.timeZoneId()));
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (listPressRef.current) {
      moveList(e, listPressRef.current);
      return;
    }
    if (pan) {
      const press = pressRef.current;
      if (press && !press.moved) {
        if (isClick(e.clientX - pan.startX, e.clientY - pan.startY, press.pointerType)) return;
        press.moved = true;
        // So that letting go outside the timeline ends the drag too.
        containerRef.current?.setPointerCapture?.(e.pointerId);
      }
      // Dragging right should reveal the PAST, the way dragging a map
      // moves the surface under the pointer rather than the viewpoint.
      const deltaMs = timeDeltaFromDrag(
        e.clientX - pan.startX,
        e.clientY - pan.startY,
        orientation,
        viewport,
        spanSeconds * 1000
      );
      setCentre(pan.startCentre - deltaMs);
      return;
    }
    if (!drag) return;
    if (!drag.moved && isClick(e.clientX - drag.startX, e.clientY - drag.startY, drag.pointerType)) return;
    draggedRef.current = true;
    const deltaMs = timeDeltaFromDrag(
      e.clientX - drag.startX,
      e.clientY - drag.startY,
      orientation,
      viewport,
      spanSeconds * 1000
    );

    const { picked } = drag;
    const { grabbed } = drag.original;
    const underPointer = (next: ResizeResult): ResizeResult & Pick<TimelineChange, "recurrence"> =>
      picked ? startingUnderPointer(picked.series, picked.occurrence, next) : next;

    if (drag.mode.kind === "resize") {
      const next = underPointer(resizeEvent(drag.original, drag.mode.edge, deltaMs));
      setDrag({
        ...drag,
        moved: true,
        preview: { ...next, endTime: next.endTime ?? undefined, ...(grabbed ? { grabbed } : {}) },
      });
      return;
    }

    const asked = moveEvent(drag.original, deltaMs);
    const moved = underPointer(
      picked?.series.due === "day" ? { ...asked, startTime: nearestDueDay(asked.startTime) } : asked
    );
    // Moving also re-ranks if the pointer crossed into another lane:
    // dragging away from the base means higher priority.
    // Measured against the canvas, not the viewport: when the stack is
    // scrolled, the canvas's rect carries the scroll offset.
    const bounds = canvasRef.current?.getBoundingClientRect();
    let rank: string | undefined;
    if (bounds) {
      const targetLane = laneFromPointer(
        e.clientX - bounds.left + drag.laneShift,
        e.clientY - bounds.top,
        orientation,
        viewport
      );
      rank = rankForLane(drag.eventId, targetLane, placements) ?? undefined;
    }
    setDrag({
      ...drag,
      moved: true,
      preview: {
        ...moved,
        endTime: moved.endTime ?? undefined,
        ...(grabbed ? { grabbed } : {}),
        ...(rank ? { rank } : {}),
      },
    });
  }

  async function handlePointerUp() {
    if (listPressRef.current) {
      endListPress();
      return;
    }
    if (pan) {
      setPan(null);
      return;
    }
    if (!drag) return;
    const { eventId, preview, occurrence } = drag;
    setDrag(null);
    if (!preview || !onChangeEvent) return;
    // Nothing actually moved -- skip a pointless encrypted round trip.
    if (
      preview.startTime === drag.original.startTime &&
      preview.endTime === drag.original.endTime &&
      !preview.rank &&
      !preview.recurrence
    ) {
      return;
    }
    const event = events.find((e) => e.id === eventId);
    if (!event) return;
    await enqueueSave(eventId, preview, occurrence, targetName(event, occurrence));
  }

  function updateKeyTarget(next: KeyTarget | null) {
    keyTargetRef.current = next;
    setKeyTarget(next);
  }

  function updateNudge(next: Nudge | null) {
    nudgeRef.current = next;
    setNudge(next);
  }

  function updateSaving(next: ReadonlyMap<string, Saving>) {
    savingRef.current = next;
    setSaving(next);
  }

  /** The times a drag or nudge starts from: the series', or one
   * occurrence's, including any change still being saved. */
  function latestTimes(
    event: TimelineItem,
    occurrence: Date | null
  ): { startTime: string; endTime?: string } {
    const latest = withInFlight(event, savingRef.current);
    if (occurrence) return occurrenceTimes(latest, occurrence);
    return { startTime: latest.startTime, endTime: latest.endTime };
  }

  function updateUndo(next: UndoEntry | null) {
    undoRef.current = next;
    setUndo(next);
    if (next) setUndoShown(true);
  }

  /**
   * Saves a drag or keyboard change, and remembers it for Undo. A moved
   * start carries its monthly/yearly pattern, skips and moves along; a
   * moved occurrence changes only its own override (applyTimelineChange).
   */
  function enqueueSave(
    eventId: string,
    preview: TimelineChange,
    occurrence: Date | null,
    name: string
  ): Promise<unknown> {
    const saved = events.find((e) => e.id === eventId);
    if (!saved) return Promise.resolve();
    const base = withInFlight(saved, savingRef.current);
    const next = applyTimelineChange(base, preview, occurrence);
    const changed = changedFields(base, next);
    const keys = Object.keys(changed) as (keyof typeof changed)[];
    let entry: UndoEntry | null = null;
    if (keys.length > 0) setMergedNote("");
    if (keys.length > 0) {
      // Undo puts back what this change replaced -- on top of anything
      // still in flight, which an earlier change (no longer undoable) set.
      // An absent field is restored as an explicit `undefined`, which the
      // save then omits (an end removed again, an override list emptied).
      const before = Object.fromEntries(keys.map((key) => [key, base[key]])) as Partial<EventContent>;
      entry = { eventId, occurrence, before, after: timelineFields(next) };
      updateUndo(entry);
      const until = next.recurrence?.until;
      if (until && until !== base.recurrence?.until) {
        const day = new Date(until).toLocaleDateString(undefined, { dateStyle: "full" });
        setAnnouncement(`${capitalise(name)} moved past the end of its repeat, which is now ${day}.`);
      }
      if (timesPerDay(next) < timesPerDay(base)) {
        const time = new Date(preview.startTime).toLocaleTimeString(undefined, { timeStyle: "short" });
        const note = `${capitalise(name)} already repeats at ${time}. The two times are now one.`;
        setAnnouncement(note);
        setMergedNote(note);
      }
    }
    return sendFields(eventId, changed, `Couldn't save the change to ${name}.`, () => {
      // A change that never landed has nothing to undo.
      if (entry && undoRef.current === entry) {
        updateUndo(null);
        setMergedNote("");
      }
    });
  }

  /**
   * Queues a save behind any earlier one and shows it until it lands. The
   * fields are applied on top of whatever is still in flight for the
   * event, so a rank saved a moment ago isn't lost by a later move, and
   * the save carries both.
   */
  function sendFields(
    eventId: string,
    fields: Partial<EventContent>,
    failure: string,
    onFailure?: () => void,
    onSuccess?: () => void
  ): Promise<unknown> {
    const inFlight = savingRef.current.get(eventId)?.fields;
    const changes: Partial<EventContent> = { ...inFlight, ...fields };
    // Settled now: another device may give it a start before this is sent.
    const item = events.find((e) => e.id === eventId);
    const toSave = item ? changesToSave(item, changes) : changes;
    const token = {};
    updateSaving(new Map(savingRef.current).set(eventId, { fields: changes, token }));
    const fail = () => {
      setAnnouncement(failure);
      onFailure?.();
    };
    const done = saveChain.current
      .then(() => onChangeRef.current?.(eventId, toSave))
      .then((result) => {
        if (result === false) fail();
        else onSuccess?.();
      }, fail)
      .finally(() => {
        // A newer change for the same event replaced this one; it stays.
        if (savingRef.current.get(eventId)?.token !== token) return;
        const next = new Map(savingRef.current);
        next.delete(eventId);
        updateSaving(next);
      });
    saveChain.current = done;
    return done;
  }

  /** Sends the pending keyboard change. It moves from "pending" to
   * "saving", so a later press on any event starts from a clean slate. */
  function commitNudge() {
    if (commitTimer.current) {
      clearTimeout(commitTimer.current);
      commitTimer.current = null;
    }
    const pending = nudgeRef.current;
    if (!pending) return;
    updateNudge(null);
    const { preview, original } = pending;
    const unchanged =
      preview.startTime === original.startTime &&
      preview.endTime === original.endTime &&
      !preview.rank &&
      !preview.recurrence;
    if (!onChangeRef.current || unchanged) return;
    void enqueueSave(pending.eventId, preview, pending.occurrence, pending.name);
  }

  /**
   * Puts back the last timeline change (one level). Anything still being
   * nudged is committed first, so Undo always means "the change I just
   * made". If the fields it changed have changed again since, from
   * another device or the editor, nothing is overwritten.
   */
  function undoLastChange() {
    commitNudge();
    const entry = undoRef.current;
    if (!entry) {
      setAnnouncement("Nothing to undo.");
      return;
    }
    updateUndo(null);
    setMergedNote("");
    const saved = events.find((e) => e.id === entry.eventId);
    if (!saved) {
      setAnnouncement("Can't undo: that event is no longer on the timeline.");
      return;
    }
    const current = withInFlight(saved, savingRef.current);
    // Named as it is now, in case it was renamed since.
    const name = targetName(current, entry.occurrence);
    if (!current.canEdit || !onChangeRef.current) {
      setAnnouncement(`Can't undo: you can no longer edit ${name}.`);
      return;
    }
    if (!hasFields(current, entry.after)) {
      setAnnouncement(`Can't undo: ${name} has changed since.`);
      return;
    }
    void sendFields(
      entry.eventId,
      entry.before,
      `Couldn't undo the change to ${name}.`,
      // Still undoable, so it can be retried -- unless a newer change has
      // taken its place meanwhile.
      () => {
        if (!undoRef.current) updateUndo(entry);
      },
      () => setAnnouncement(`Undid the change to ${name}.`)
    );
  }

  function handleUndoKey(e: React.KeyboardEvent) {
    // Not gated on the button: the first change may still be a pending
    // nudge, which undoing commits and then puts back.
    if (!isUndoKey(e) || editsText(e.target) || !onChangeEvent) return;
    e.preventDefault();
    undoLastChange();
  }

  /** Opens an event, first waiting for any of its changes still being
   * saved so the editor doesn't start from (and save back) stale times. */
  async function openEvent(event: TimelineItem, origin: DOMRect, occurrenceStart: Date) {
    commitNudge();
    if (savingRef.current.has(event.id)) await saveChain.current;
    onEditEvent(event.id, origin, occurrenceStart);
  }

  /**
   * The keyboard equivalent of every drag (WCAG 2.5.7): arrows along the
   * time axis move the focused event, Shift moves its end, Alt+Shift its
   * start, and arrows across the axis re-rank it. Changes preview at once,
   * are announced, and are saved together once the keys go quiet.
   */
  /** A click on an event, on its name or on the event itself. */
  function handleEventClick(e: React.MouseEvent<HTMLElement>, event: TimelineItem, occurrence: Occurrence) {
    // `detail` is 0 for a click made with the keyboard.
    if (e.detail > 0 && draggedRef.current) return;
    // Starting a drag cancels the press's default action, which includes
    // focusing the button. Whatever opens from here gives focus back to
    // what had it, so it has to be the event's name.
    const name = e.currentTarget.matches(".event-modal-label")
      ? e.currentTarget
      : findName(event.id, occurrence.start.getTime());
    // In a rolodex it may be too far off to be drawn.
    (name ?? containerRef.current)?.focus({ preventScroll: true });
    // Which occurrence it is, not where it is now: a moved one is skipped
    // or moved again by the start the series gives it.
    void openEvent(event, e.currentTarget.getBoundingClientRect(), occurrence.recurrenceId);
  }

  /** `listedAs` is its name in the rolodex, if that is where it is. */
  function handleEventKeyDown(e: React.KeyboardEvent, event: TimelineItem, labelled: Occurrence, listedAs?: string) {
    if (!event.canEdit || !onChangeEvent) return;
    const adjustment = keyboardAdjustment(e.key, e, orientation);
    if (!adjustment) return;
    e.preventDefault();

    if (nudgeRef.current && nudgeRef.current.eventId !== event.id) commitNudge();
    // The target lasts while the label keeps focus (it's reset on focus
    // and blur), and only while that occurrence is still on screen, which
    // keepInView sees to; anything else starts from the label's own.
    const kept = keyTargetRef.current;
    const placed = placements.find((p) => p.item.id === event.id)?.item;
    const stillThere =
      kept?.eventId === event.id &&
      (kept.occurrence === null ||
        placed?.occurrences.some((o) => o.recurrenceId.getTime() === kept.occurrence!.getTime()));
    const target: KeyTarget = stillThere
      ? kept!
      : { eventId: event.id, occurrence: labelled.moved ? labelled.recurrenceId : null };
    if (target !== kept) updateKeyTarget(target);
    const { occurrence } = target;
    // Any other event's change has been sent, so this is either our own
    // unsaved change or nothing.
    const pending = nudgeRef.current;
    const latest = withInFlight(event, savingRef.current);
    // Of several times of day, the keys keep to the one they started on,
    // though the label passes to whichever is first in view.
    const inView = (at?: Date) => placed?.occurrences.find((o) => !o.moved && o.recurrenceId.getTime() === at?.getTime());
    // A name in the list is that of one occurrence. Otherwise it is on the
    // first in view.
    const own = listedAs ? labelled.recurrenceId : placed?.occurrences.find((o) => !o.moved)?.recurrenceId;
    const grabbed =
      !occurrence && !pending && hasExtraTimes(latest) ? (inView(target.grabbed)?.recurrenceId ?? own) : undefined;
    const original: TimelineChange =
      pending?.original ?? (grabbed ? grabbing(latest, grabbed) : latestTimes(event, occurrence));
    const current: TimelineChange = pending?.preview ?? { ...original };
    const name = targetName(event, occurrence);

    // Of a series, the occurrence on screen moves by exactly one step.
    const shown = occurrence || original.grabbed ? undefined : own;
    const settle = (asked: TimelineChange): TimelineChange =>
      shown
        ? startingUnderPointer(pending ? applyTimelineChange(latest, pending.preview, null) : latest, shown, asked)
        : asked;

    // Chosen weekdays move along with a series, which its new time alone
    // doesn't say.
    const daysAfter = (change: TimelineChange): string => {
      const before = pending ? applyTimelineChange(latest, pending.preview, null) : latest;
      if (occurrence || !before.recurrence?.byDay || !["DAILY", "WEEKLY"].includes(before.recurrence.freq)) return "";
      const { recurrence } = applyTimelineChange(latest, change, null);
      if (!recurrence || weekdaysOf(recurrence, null).join() === weekdaysOf(before.recurrence, null).join()) return "";
      return ` ${describeRecurrence(recurrence)}.`;
    };

    const next = applyAdjustment(adjustment, event, name, targetName(event, null), current, settle, daysAfter);
    if (!next) return;
    if (adjustment.kind !== "rank") {
      if (listedAs) {
        // The list stays with it, so it stays in the middle.
        const by = new Date(next.asked.startTime).getTime() - new Date(current.startTime).getTime();
        rolodex.follow(listedAs, labelled.start.getTime() + by);
      } else keepInView(event.id, occurrence ?? target.grabbed ?? grabbed ?? null, adjustment, current, next.asked);
    }
    if (original.grabbed) {
      // `event` is as drawn, so after the first press it isn't there any more.
      const before = withInFlight(events.find((e) => e.id === event.id) ?? event, savingRef.current);
      const landed = movingOccurrence(before, new Date(original.grabbed), next.change)?.landed;
      updateKeyTarget({ ...target, grabbed: landed ?? target.grabbed });
      if (listedAs && landed) setFocusedAt((focused) => focused && { ...focused, at: landed.getTime() });
    }

    updateNudge({ eventId: event.id, occurrence, original, preview: next.change, name });
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(commitNudge, KEYBOARD_COMMIT_DELAY_MS);
  }

  /**
   * Pans so a keyboard change can't carry the event off screen, which
   * would unmount its label and drop keyboard focus. The label sits on the
   * first visible occurrence (pinned to the view's start while that one is
   * already in progress), and a change shifts every occurrence of a series
   * alike, so that occurrence is the one followed -- the first one that
   * isn't moved, since moved ones don't shift with the series. A moved
   * occurrence changed on its own is followed itself, and so is the one
   * whose time of day changes when there are several. Either way the
   * series stays on screen, so the label (on whichever occurrence is
   * first) does too.
   */
  function keepInView(
    eventId: string,
    occurrence: Date | null,
    adjustment: Exclude<KeyboardAdjustment, { kind: "rank" }>,
    current: TimelineChange,
    next: TimelineChange
  ) {
    const placed = placements.find((p) => p.item.id === eventId)?.item;
    const labelled = occurrence
      ? placed?.occurrences.find((o) => o.recurrenceId.getTime() === occurrence.getTime())
      : placed?.occurrences.find((o) => !o.moved);
    if (!placed || !labelled) return;
    const shift = (from?: string, to?: string) =>
      from && to ? new Date(to).getTime() - new Date(from).getTime() : 0;
    const startMs = labelled.start.getTime();
    const start = { before: startMs, after: startMs + shift(current.startTime, next.startTime) };
    // An occurrence already in progress has its start off screen and its
    // label pinned to the view's start; what can carry it out of view is
    // its end, moving earlier. (Moving later, nothing can.)
    const clipped = startMs < viewStart.getTime();
    const movingEarlier = shift(current.startTime, next.startTime) < 0;
    const followsEnd =
      (adjustment.kind === "resize" && adjustment.edge === "end") ||
      (adjustment.kind === "move" && clipped && movingEarlier);
    // An open-ended event given an end by Shift+arrow had no end on screen
    // to follow; its start is all there is to keep in view.
    const end =
      followsEnd && labelled.end
        ? {
            before: labelled.end.getTime(),
            after: labelled.end.getTime() + shift(current.endTime, next.endTime),
          }
        : null;

    const pan = panToKeepInView(
      { startMs: viewStart.getTime(), endMs: viewEnd.getTime() },
      start,
      end,
      // Room for the label, which sits just after the start.
      placed.labelMs
    );
    if (pan !== 0) moveView((c) => c + pan);
  }

  /** The preview after one key press, announcing the result: `asked` is one
   * step from `current`, and `change` is what `settle` makes of it for the
   * series. Null when there was nothing to do. */
  function applyAdjustment(
    adjustment: KeyboardAdjustment,
    event: TimelineItem,
    name: string,
    seriesName: string,
    current: TimelineChange,
    settle: (asked: TimelineChange) => TimelineChange,
    daysAfter: (change: TimelineChange) => string
  ): { asked: TimelineChange; change: TimelineChange } | null {
    const stepMs = keyboardStepMs(spanSeconds * 1000);
    const day = event.due === "day";
    const format = (iso: string) =>
      new Date(iso).toLocaleString(undefined, {
        // The date matters too: at week or month zoom a press moves days.
        weekday: "short",
        month: "short",
        day: "numeric",
        ...(day ? {} : { hour: "numeric", minute: "2-digit", ...(stepMs < 60_000 ? { second: "2-digit" } : {}) }),
      });

    if (adjustment.kind === "rank") {
      const step = rankStep(
        event.id,
        adjustment.direction,
        placements.map((p) => p.item),
        viewEnd.getTime(),
        labelGapMs
      );
      const raising = adjustment.direction === 1;
      if (!step) {
        setAnnouncement(
          `${capitalise(seriesName)} is already ${raising ? "above" : "below"} every event it overlaps.`
        );
        return null;
      }
      // Priority belongs to the series, which shares one row.
      const other = step.past.event.title?.trim() || "untitled event";
      setAnnouncement(`${capitalise(seriesName)} ${raising ? "raised above" : "lowered below"} ${other}.`);
      const change = { ...current, rank: step.rank };
      return { asked: change, change };
    }

    const delta = adjustment.direction * stepMs;
    if (event.due) {
      if (adjustment.kind === "resize") {
        setAnnouncement(`${capitalise(name)} is a deadline and has no start or end.`);
        return null;
      }
      const startTime = day
        ? dueDaysLater(current.startTime, Math.trunc(delta / DAY_MS) || adjustment.direction)
        : moveEvent(current, delta).startTime;
      setAnnouncement(`${capitalise(name)} is now due ${format(startTime)}.`);
      const change = { ...current, startTime };
      return { asked: change, change };
    }
    if (adjustment.kind === "move") {
      const stepped = moveEvent(current, delta);
      const asked = { ...current, startTime: stepped.startTime, endTime: stepped.endTime ?? undefined };
      const moved = settle(asked);
      setAnnouncement(
        `${capitalise(name)} moved to ${format(moved.startTime)}${
          moved.endTime ? ` until ${format(moved.endTime)}` : ""
        }.${daysAfter(moved)}`
      );
      return { asked, change: moved };
    }

    // A moment has no end to move, as it has no end handle to drag. Its
    // end is given in the edit panel, or by making it continuous first.
    if (adjustment.edge === "end" && !current.endTime && !event.continuous) {
      setAnnouncement(`${capitalise(name)} is a moment and has no end.`);
      return null;
    }
    const stepped = resizeEvent(current, adjustment.edge, delta);
    const asked = { ...current, startTime: stepped.startTime, endTime: stepped.endTime ?? undefined };
    const resized = settle(asked);
    setAnnouncement(
      adjustment.edge === "start"
        ? `${capitalise(name)} starts ${format(resized.startTime)}.${daysAfter(resized)}`
        : `${capitalise(name)} ends ${format(resized.endTime!)}.`
    );
    return { asked, change: resized };
  }

  const undoEvent = undo && events.find((e) => e.id === undo.eventId);
  const undoLabel = undoEvent ? `Undo change to ${targetName(undoEvent, undo.occurrence)}` : "Undo";

  const [earlierKey, laterKey] = timeAxisKeys(orientation).map((k) => KEY_NAMES[k]);
  const [towardKey, awayKey] = stackAxisKeys(orientation).map((k) => KEY_NAMES[k]);
  const keysHelp =
    `Arrow keys: ${laterKey} or ${earlierKey} moves the event later or earlier; ` +
    `with Shift, changes its end; with Alt and Shift, changes its start. ` +
    `${awayKey} or ${towardKey} raises or lowers its priority.`;
  const movedKeysHelp =
    `This occurrence was moved. Arrow keys: ${laterKey} or ${earlierKey} moves only this ` +
    `occurrence later or earlier; with Shift, changes its end; with Alt and Shift, its start. ` +
    `${awayKey} or ${towardKey} raises or lowers the whole series' priority.`;
  const dueKeysHelp =
    `Arrow keys: ${laterKey} or ${earlierKey} moves the deadline later or earlier. ` +
    `${awayKey} or ${towardKey} raises or lowers its priority.`;

  /**
   * Continuous zoom on the wheel: scrolling up zooms in, down zooms out.
   * The factor is derived from the scroll magnitude so a trackpad's small
   * increments feel smooth rather than stepping, and the exponential form
   * keeps zooming perceptually even across nine orders of magnitude --
   * a fixed additive step would crawl at one end and leap at the other.
   */
  const { stepBy } = rolodex;
  const forward = orientation.direction === "forward";
  const wheelSumRef = useRef<WheelSum>({ px: 0, at: 0 });
  // Attached natively because React's wheel listener is passive, where
  // `preventDefault` does nothing: the wheel would zoom *and* scroll the
  // stack, jerking the view away from the base mid-zoom.
  useEffect(() => {
    const element = stackRef.current;
    if (!element) return;
    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      // With Ctrl it is a pinch, which always zooms.
      if (crowdedNow && !e.ctrlKey && (e.target as Element).closest(".timeline-names")) {
        const { steps, sum } = wheelSteps(wheelSumRef.current, e);
        wheelSumRef.current = sum;
        if (steps !== 0) stepBy(forward ? steps : -steps);
        return;
      }
      zoomBy(Math.exp(e.deltaY * 0.002));
    };
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [zoomBy, stepBy, crowdedNow, forward]);

  function handlePan(fractionOfSpan: number) {
    moveView((current) => current + spanSeconds * 1000 * fractionOfSpan);
  }

  /** An event's name, on its first occurrence in view: what is clicked,
   * focused and read out for the whole series. */
  function renderName(event: TimelineItem, occurrence: Occurrence, shift = 0, listedAs?: string) {
    const shape = occurrenceShape(occurrence.end, event.continuous);
    const done = isDone(event, occurrence.recurrenceId);
    // The key help describes what the arrow keys will change, which is kept
    // while the name has focus even if it passes to another occurrence.
    const deadline = event.due || done ? undefined : deadlineOf(event, occurrence.start);
    const dueText = deadline && deadlineText(deadline);
    const keysMoveOccurrence =
      keyTarget?.eventId === event.id ? keyTarget.occurrence !== null : occurrence.moved;
    return (
      <button
        type="button"
        className={`event-modal-label${done ? " event-label-done" : ""}`}
        data-label-key={labelKey(event, done)}
        data-event-id={event.id}
        data-start={occurrence.start.getTime()}
        aria-current={listedAs !== undefined && listedAs === rolodex.current ? "true" : undefined}
        tabIndex={
          listedAs === undefined || (tabbable ? tabbable.has(listedAs) : listedAs === rolodex.current) ? undefined : -1
        }
        // Before its start, or after.
        style={
          shift === 0
            ? undefined
            : { [(orientation.direction === "forward") === shift > 0 ? "right" : "left"]: -shift }
        }
        aria-describedby={
          [
            event.due ? null : shape === "moment" ? momentHelpId : shape === "continuous" ? continuousHelpId : null,
            event.canEdit && onChangeEvent
              ? keysMoveOccurrence
                ? movedKeysHelpId
                : event.due
                  ? dueKeysHelpId
                  : keysHelpId
              : null,
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
        // In a rolodex, dragging a name moves the list (see beginPan).
        onPointerDown={(e) => {
          if (!crowdedNow) beginDrag(e, event, { kind: "move" }, occurrence);
        }}
        onKeyDown={(e) => handleEventKeyDown(e, event, occurrence, listedAs)}
        // Each focus starts afresh from the occurrence the
        // label is on (a label unmounted while focused
        // never blurs).
        onFocus={() => {
          updateKeyTarget(null);
          setFocusedName(event.id);
          if (vertical) {
            setFocusedAt({ eventId: event.id, key: listedAs ?? event.id, startMs: new Date(event.startTime).getTime() });
          }
          if (listedAs !== undefined) rolodex.goTo(listedAs);
        }}
        onBlur={() => {
          updateKeyTarget(null);
          setFocusedName((current) => (current === event.id ? null : current));
          setFocusedAt(null);
          commitNudge();
        }}
        onClick={(e) => handleEventClick(e, event, occurrence)}
      >
        {done && (
          <>
            <span className="visually-hidden">Done: </span>
            <span aria-hidden="true" className="done-mark">
              &#10003;
            </span>
          </>
        )}
        {event.due && (
          <>
            <span className="visually-hidden">Due: </span>
            <DueIcon />
          </>
        )}
        {event.important && (
          <>
            <span className="visually-hidden">Important: </span>
            <span aria-hidden="true" className="important-star">
              &#9733;
            </span>
          </>
        )}
        {event.title?.trim() ? (
          <span className="event-modal-title">{event.title}</span>
        ) : (
          <span className="event-modal-square" aria-label="Untitled event" />
        )}
        {dueText && <span className="visually-hidden">, due {dueText}</span>}
      </button>
    );
  }

  return (
    <section className="timeline" aria-label="Timeline" onKeyDown={handleUndoKey}>
      <div className="timeline-controls">
        <div className="timeline-control-group" role="group" aria-label="Zoom">
          <button type="button" onClick={() => zoomSmoothlyBy(2)} aria-label="Zoom out">
            &minus;
          </button>
          <span className="timeline-scale" aria-live="polite">
            {currentScale.label}
          </span>
          <button type="button" onClick={() => zoomSmoothlyBy(0.5)} aria-label="Zoom in">
            +
          </button>
        </div>

        <div className="timeline-control-group" role="group" aria-label="Pan">
          <button type="button" onClick={() => handlePan(-0.25)} aria-label="Move back in time">
            &larr;
          </button>
          <button type="button" onClick={() => moveView(Date.now())}>
            Now
          </button>
          <button type="button" onClick={() => handlePan(0.25)} aria-label="Move forward in time">
            &rarr;
          </button>
        </div>

        {/* The same as clicking an empty spot, without a pointer. */}
        {onNewEvent && (
          <div className="timeline-control-group">
            <button type="button" onClick={() => newEventAt(centre)} aria-describedby={newEventHelpId}>
              New event
            </button>
            <span id={newEventHelpId} hidden>
              Starts in the middle of the view.
            </span>
          </div>
        )}

        {undoShown && (
          <button
            type="button"
            className="header-link timeline-undo"
            aria-disabled={!undo}
            aria-keyshortcuts="Control+Z Meta+Z"
            onClick={undoLastChange}
          >
            {undoLabel}
          </button>
        )}

        <button
          type="button"
          className="header-link"
          aria-expanded={showLayoutOptions}
          onClick={() => setShowLayoutOptions((v) => !v)}
        >
          {showLayoutOptions ? "Hide layout options" : "Layout options"}
        </button>
      </div>

      <p id={keysHelpId} className="visually-hidden">
        {keysHelp}
      </p>
      <p id={movedKeysHelpId} className="visually-hidden">
        {movedKeysHelp}
      </p>
      <p id={dueKeysHelpId} className="visually-hidden">
        {dueKeysHelp}
      </p>
      {/* Read with an item's name: a moment is drawn as a line and a
          continuous item as a bar fading out, and these say the same in
          words. */}
      <p id={momentHelpId} className="visually-hidden">
        Moment, no end.
      </p>
      <p id={continuousHelpId} className="visually-hidden">
        Continuous, no end.
      </p>
      <p
        className="visually-hidden"
        aria-live="polite"
        data-testid="timeline-announcer"
      >
        {announcement}
      </p>

      {/* Announced with the rest, above. */}
      {mergedNote && <p className="field-hint">{mergedNote}</p>}

      {showLayoutOptions && (
        <div className="timeline-controls-panel">
        <label className="inline-label">
          Layout
          <select
            value={`${orientation.axis}:${orientation.direction}`}
            onChange={(e) => {
              const [axis, direction] = e.target.value.split(":") as [
                Orientation["axis"],
                Orientation["direction"],
              ];
              chooseLayout({
                axis,
                direction,
                // Keep the base valid: it must stay perpendicular to time.
                base: validBases(axis).includes(orientation.base)
                  ? orientation.base
                  : validBases(axis)[0]!,
              });
            }}
          >
            <option value="horizontal:forward">Horizontal, past &rarr; future</option>
            <option value="horizontal:reverse">Horizontal, future &rarr; past</option>
            <option value="vertical:forward">Vertical, past &rarr; future</option>
            <option value="vertical:reverse">Vertical, future &rarr; past</option>
          </select>
        </label>

        <label className="inline-label">
          Base
          <select
            value={orientation.base}
            onChange={(e) =>
              chooseLayout({ ...orientation, base: e.target.value as Orientation["base"] })
            }
          >
            {validBases(orientation.axis).map((base) => (
              <option key={base} value={base}>
                {base}
              </option>
            ))}
          </select>
        </label>
        </div>
      )}

      {/* Announces only how many don't fit, which scrolling doesn't
          change: the per-side counts below change at every lane boundary,
          and as a live region they'd be read out over and over while
          scrolling. */}
      <p className="visually-hidden" role="status">
        {notFitting > 0
          ? `${notFitting} ${
              notFitting === 1 ? "event doesn't" : "events don't"
            } fit in the timeline; scroll it to see them.`
          : ""}
      </p>
      {rolodexNames && (
        <p className="stack-overflow-note" data-testid="names-crowded">
          The names don&rsquo;t all fit. Scroll or drag them to go through them.
          {rolodexNames.leftOut > 0 && ` ${rolodexNames.leftOut} more in progress.`}
        </p>
      )}
      {!rolodexNames && names !== null && names.leftOut > 0 && (
        <p className="stack-overflow-note" data-testid="names-left-out">
          {names.leftOut === 1 ? "1 name doesn't fit." : `${names.leftOut} names don't fit.`} Zoom in to see{" "}
          {names.leftOut === 1 ? "it" : "them"}.
        </p>
      )}
      {overflowing && (
        <div className="stack-overflow-note">
          <span data-testid="stack-overflow-summary">{overflowSummary(hidden, sides)}</span>
          {/* Both buttons stay while the stack overflows, disabled rather
              than removed when their side has nothing left, so pressing one
              to the end doesn't drop keyboard focus. aria-disabled, since a
              natively disabled button loses focus too. */}
          {(["beyond", "towardBase"] as const).map((side) => (
            <button
              key={side}
              type="button"
              className="header-link"
              aria-disabled={hidden[side] === 0}
              onClick={() => {
                if (hidden[side] > 0) scrollStack(side === "beyond" ? "beyond" : "base");
              }}
            >
              {SIDE_WORDS[sides[side]].scroll}
            </button>
          ))}
        </div>
      )}

      <div
        ref={frameRef}
        className={`timeline-frame frame-base-${orientation.base}`}
        onPointerDownCapture={(e) => (framePointerRef.current = e.pointerType)}
        onPointerMove={(e) => {
          if (e.buttons === 0) setNearEdge(opensColumns(e, e.pointerType));
        }}
        onPointerLeave={() => setNearEdge(false)}
        onClick={(e) => {
          // On the events' side, handleClick decides.
          const beside = e.target === e.currentTarget || (e.target as Element).classList.contains("time-edge");
          if (beside && opensColumns(e, framePointerRef.current)) setColumnsOpen(true);
        }}
      >
        {vertical && columnsOpen ? (
          <TimeColumns
            id={columnsId}
            levels={grid}
            view={gridView}
            onMoveBy={(ms) => moveView((current) => current + ms)}
            onMoveTo={moveView}
          />
        ) : (
          <TimelineLabels levels={grid} view={gridView} axis={orientation.axis} />
        )}
        <div
          className="timeline-stack"
          ref={stackRef}
          onPointerDownCapture={() => (pressRef.current = null)}
          onPointerDown={beginPan}
          onClick={handleClick}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => {
            pressRef.current = null;
            void handlePointerUp();
          }}
        >
        {/* Edge cues: a fade and a chevron on each edge with events hidden
            past it. Decorative; the note above says the same in words. */}
        {(["beyond", "towardBase"] as const).map((side) =>
          overflowing && hidden[side] > 0 ? (
            <div
              key={side}
              className={`stack-cue stack-cue-${sides[side]}`}
              style={
                orientation.axis === "horizontal"
                  ? { right: scrollbarGutter }
                  : { bottom: scrollbarGutter, ...(side === "beyond" ? { [sides.beyond]: namesWidth } : {}) }
              }
              aria-hidden="true"
            >
              <span className="stack-cue-chevron" />
            </div>
          ) : null
        )}
        <div
          className={`timeline-viewport timeline-${orientation.axis} direction-${orientation.direction} base-${orientation.base}${
            overflowing ? " timeline-scrollable" : ""
          }`}
          ref={containerRef}
          tabIndex={0}
          // A role is needed for the label to count: aria-label on a plain
          // div is prohibited, so screen readers ignored it.
          role="group"
          aria-label="Timeline events"
          onScroll={handleScroll}
        >
          <div
            className="timeline-canvas"
            ref={canvasRef}
            style={{
              width: orientation.axis === "vertical" ? viewport.width : undefined,
              height: orientation.axis === "horizontal" ? viewport.height : undefined,
            }}
          >
            <TimelineGrid
              levels={grid}
              axis={orientation.axis}
              depth={orientation.axis === "horizontal" ? viewport.height : viewport.width}
            />

            {/* Present indicator */}
            {nowFraction >= 0 && nowFraction <= 1 && (
              <div
                className={`present-indicator present-${orientation.axis}`}
                data-testid="present-indicator"
                style={
                  orientation.axis === "horizontal"
                    ? {
                        left: `${
                          (orientation.direction === "forward" ? nowFraction : 1 - nowFraction) * 100
                        }%`,
                      }
                    : {
                        top: `${
                          (orientation.direction === "forward" ? nowFraction : 1 - nowFraction) * 100
                        }%`,
                      }
                }
                aria-hidden="true"
              />
            )}

            {/* From each event's start to the names. Under the events, so a
                line behind other lanes never crosses what they show. */}
            {names && (
              <svg className="name-lines" width={viewport.width} height={viewportSize.height} aria-hidden="true">
                <path
                  d={(rolodexNames
                    ? [
                        ...rolodexNames.inProgress.map(({ key, lane }) => ({ key, lane })),
                        ...rolodexNames.rows.map(({ entry }) => ({ key: entry.key, lane: entry.lane })),
                      ]
                    : placements.map(({ item, lane }) => ({ key: item.id, lane }))
                  )
                    .map(({ key, lane }) => {
                      const at = (rolodexNames ?? names).placed.get(key);
                      const from = (lane + 1) * laneSize;
                      const to = overflowing ? viewport.width : namesOffset;
                      if (!at || to <= from) return "";
                      const [x1, x2] =
                        orientation.base === "left" ? [from, to] : [viewport.width - from, viewport.width - to];
                      return `M${x1} ${lineAt(at.startPx, viewportSize.height)}H${x2}`;
                    })
                    .join("")}
                />
              </svg>
            )}

            {/* Rendered in the stable order of `events`, not rank order: if
                re-ranking reordered the DOM, the focused label would be
                moved and lose keyboard focus. */}
            {inEventOrder.map(({ item, lane }) => {
              const { event, occurrences, due } = item;
              const openEnded = item.endMs === null;
              const toBase = fillToBase(lane, orientation, viewport.laneSize);

              return (
                <div
                  key={event.id}
                  className={`event-series${event.important ? " event-series-important" : ""}`}
                  data-testid={`event-series-${event.id}`}
                  data-lane={lane}
                  data-occurrences={occurrences.length}
                >
                  {occurrences.map((occurrence, index) => {
                    const shape = occurrenceShape(occurrence.end, event.continuous);
                    const startFraction = timeFraction(occurrence.start, viewStart, viewEnd);
                    // A moment is drawn as a mark at its start; a
                    // continuous item runs to the edge of the view.
                    const endFraction = occurrence.end
                      ? timeFraction(occurrence.end, viewStart, viewEnd)
                      : shape === "moment"
                        ? startFraction
                        : 1;
                    const rect = rectFor(
                      Math.max(0, Math.min(1, startFraction)),
                      Math.max(0, Math.min(1, endFraction)),
                      lane,
                      orientation,
                      viewport
                    );
                    // In a vertical layout the event itself is what is
                    // dragged and clicked, so it reaches far enough from its
                    // start to hit. Its fill keeps the real length.
                    const targetHeight = Math.max(rect.height, vertical ? MIN_TARGET_PX : 2);
                    const reversed = vertical && orientation.direction === "reverse";
                    // The name belongs to the series, not to each repeat, so
                    // only the first visible occurrence carries it.
                    const isFirst = index === 0;
                    // Dragging, resizing and arrow keys change the whole
                    // series -- except on a moved occurrence, which isn't
                    // where the series puts it and wouldn't follow: there
                    // they change only that occurrence.
                    const target = occurrence.moved ? occurrence.recurrenceId : null;
                    const what = targetName(event, target);
                    // The name has the mark for its own occurrence. The others
                    // have one where there is room, and only look done then:
                    // paler alone would say it by colour only.
                    const named = isFirst;
                    const next = occurrences[index + 1];
                    const gapPx = next ? (next.start.getTime() - occurrence.start.getTime()) / msPerPx : Infinity;
                    const done = isDone(event, occurrence.recurrenceId) && (named || gapPx >= DONE_MARK_PX);
                    // Only its name and when it is due are in view.
                    const before = shape !== "continuous" && isOverBefore(occurrence, viewStart);

                    return (
                      <div
                        key={`${event.id}-${index}`}
                        className={`event-modal${openEnded ? " event-modal-open-ended" : ""}${
                          shape === "moment" ? " event-modal-moment" : ""
                        }${event.due ? " event-modal-due" : ""}${
                          event.important ? " event-modal-important" : ""
                        }${done ? " event-modal-done" : ""}${vertical && event.canEdit ? " event-modal-draggable" : ""}${occurrence.skipped ? " event-modal-skipped" : ""}${before ? " event-modal-before" : ""}`}
                        style={{
                          left: rect.left,
                          top: rect.top - (reversed ? targetHeight - rect.height : 0),
                          width: Math.max(rect.width, 2),
                          height: targetHeight,
                        }}
                        data-testid={isFirst ? `event-modal-${event.id}` : undefined}
                        data-lane={lane}
                        // In a vertical layout the name is elsewhere, and does
                        // the same for everyone who can't point at this.
                        {...(vertical && {
                          onPointerDown: (e: React.PointerEvent) =>
                            beginDrag(e, event, { kind: "move" }, occurrence),
                          onClick: (e: React.MouseEvent<HTMLElement>) => {
                            // Not on a resize handle.
                            if (e.target === e.currentTarget) handleEventClick(e, event, occurrence);
                          },
                        })}
                      >
                        {/* The event stays in its lane; only its fill
                            reaches down to the base, and lets clicks
                            through to whatever is in the lanes below. */}
                        <div
                          className={`event-modal-fill fade-${orientation.base}${
                            openEnded ? " fade-open-ended" : ""
                          }`}
                          // A moment's line stays in its own lane rather
                          // than crossing the events below it.
                          style={{
                            ...(shape === "moment" ? {} : { [toBase.side]: -toBase.px }),
                            ...(vertical && {
                              height: Math.max(rect.height, 2),
                              marginTop: reversed ? "auto" : undefined,
                            }),
                          }}
                          aria-hidden="true"
                        />

                        {/* A moment is a point in time: no edges to drag. */}
                        {event.canEdit && shape !== "moment" && !before && (
                          <>
                            <span
                              className="resize-handle resize-start"
                              role="separator"
                              aria-label={`Adjust start of ${what}`}
                              onPointerDown={(e) =>
                                beginDrag(e, event, { kind: "resize", edge: "start" }, occurrence)
                              }
                            />
                            <span
                              className="resize-handle resize-end"
                              role="separator"
                              aria-label={`Adjust end of ${what}`}
                              onPointerDown={(e) =>
                                beginDrag(e, event, { kind: "resize", edge: "end" }, occurrence)
                              }
                            />
                          </>
                        )}

                        {done && !named && (
                          <span aria-hidden="true" className="done-mark done-mark-alone">
                            &#10003;
                          </span>
                        )}
                        {isFirst && !vertical && renderName(event, occurrence, item.labelShift)}
                      </div>
                    );
                  })}
                  {due.map(({ occurrence, due: at }) => {
                    const ends = occurrence.end ?? occurrence.start;
                    const clamp = (date: Date) => Math.max(0, Math.min(1, timeFraction(date, viewStart, viewEnd)));
                    const rect = rectFor(Math.min(clamp(ends), clamp(at)), clamp(at), lane, orientation, viewport);
                    return (
                      // What it says is in the event's name too, for those
                      // who can't see or point at it.
                      <div
                        key={`due-${occurrence.recurrenceId.getTime()}`}
                        className={`due-line due-line-${orientation.axis} due-line-${orientation.direction}${event.important ? " due-line-important" : ""}`}
                        style={rect}
                        data-testid={`due-${event.id}`}
                        aria-hidden="true"
                      >
                        {at <= viewEnd && (
                          <span
                            className="due-end"
                            title={`${event.title?.trim() || "Untitled event"}, due ${deadlineText(deadlineOf(event, occurrence.start)!)}`}
                            onClick={(e) => handleEventClick(e, event, occurrence)}
                          >
                            <DueIcon />
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
        {names && (
          <TimelineNames
            names={
              rolodexNames
                ? [
                    ...rolodexNames.inProgress.map(({ key, item }) => ({
                      id: key,
                      name: renderName(item.event, item.occurrences[0]!),
                    })),
                    ...rolodexNames.rows.map(({ entry: { key, event, occurrence }, top }) => ({
                      id: key,
                      name: renderName(event, occurrence, 0, key),
                      current: key === rolodex.current,
                      hiddenAt: top,
                    })),
                  ]
                : inEventOrder.map(({ item }) => ({
                    id: item.id,
                    name: renderName(item.event, item.occurrences[0]!),
                  }))
            }
            placed={(rolodexNames ?? names).placed}
            rolodex={rolodexNames !== null}
            moving={!rolodex.resting}
            onOver={setOverNames}
            onFocusInside={(inside) => setTabbable(inside ? new Set(listed.map(({ key }) => key)) : null)}
            nameHeight={nameHeight}
            length={viewportSize.height}
            base={orientation.base === "left" ? "left" : "right"}
            offset={namesOffset}
            width={namesWidth}
            covering={overflowing}
          />
        )}
        </div>
        {vertical && (
          <div className="time-edge">
            <button
              type="button"
              className={`time-handle${columnsOpen || nearEdge ? " time-handle-full" : ""}`}
              aria-label="Time columns"
              aria-expanded={columnsOpen}
              aria-controls={columnsOpen ? columnsId : undefined}
              onClick={() => {
                setColumnsOpen(!columnsOpen);
                setNearEdge(false);
              }}
            >
              <svg viewBox="0 0 8 12" aria-hidden="true">
                <path d={columnsOpen ? "M1 0L7 6L1 12Z" : "M7 0L1 6L7 12Z"} />
              </svg>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** The overflow note's text: "3 more events above." or, scrolled part
 * way, "3 more events above, 2 below." */
function overflowSummary(
  hidden: { towardBase: number; beyond: number },
  sides: { towardBase: BaseEdge; beyond: BaseEdge }
): string {
  const [first, second] = (["beyond", "towardBase"] as const)
    .filter((side) => hidden[side] > 0)
    .map((side) => ({ count: hidden[side], where: SIDE_WORDS[sides[side]].where }));
  // Overflowing by less than a lane: every event is (just) in view.
  if (!first) return "Scroll the timeline to see the rest of the stack.";
  const lead = `${first!.count} more ${first!.count === 1 ? "event" : "events"} ${first!.where}`;
  return second ? `${lead}, ${second.count} ${second.where}.` : `${lead}.`;
}

function scrollBoxOf(element: HTMLElement): Omit<ScrollBox, "scrollTop" | "scrollLeft"> {
  return {
    scrollHeight: element.scrollHeight,
    scrollWidth: element.scrollWidth,
    clientHeight: element.clientHeight,
    clientWidth: element.clientWidth,
  };
}
