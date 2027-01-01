import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLabelStrength, useTextFade } from "../hooks/useLabelStrength.js";
import { useTextSize } from "../hooks/useTextSize.js";
import {
  columnFades,
  labelsStandAlone,
  limitedDrag,
  monthGoesWithDay,
  unitsLater,
  valuesAround,
  type DateUnit,
  type TimeColumnId,
} from "../lib/timeColumns.js";
import { motionAllowed } from "../lib/motion.js";
import { GRID_LEVELS, type GridLevelLines, type GridView } from "../lib/timelineGrid.js";
import { isClick } from "../lib/timelineInteraction.js";
import { LABEL_SPACE_PX, labelTexts, longestTexts, placeLabels, READABLE_TEXT, stripWidth, timesOnly } from "../lib/timelineLabels.js";
import { TimelineGrid } from "./TimelineGrid.js";
import { TimelineLabels } from "./TimelineLabels.js";

/** How many days, months or years are shown on each side of the middle. */
const NEIGHBOURS = 2;
/** The width of the button beside the open columns. */
const HANDLE_PX = 24;

interface TimeColumnsProps {
  id: string;
  levels: GridLevelLines[];
  view: GridView;
  /** Moves the middle of the view by this many ms. */
  onMoveBy: (ms: number) => void;
  /** Moves the middle of the view to a time. */
  onMoveTo: (ms: number) => void;
}

const NAMES: Record<TimeColumnId, string> = { time: "Time", day: "Day", month: "Month", year: "Year" };

/** A press on a column. */
interface ColumnDrag {
  column: TimeColumnId;
  startX: number;
  startY: number;
  /** How far it has followed, and when. */
  y: number;
  at: number;
  moved: boolean;
  /** Until it is let go. What is left is for the click that follows. */
  down: boolean;
  /** How much of its day, month or year had passed in the middle of the view
   * when it began. The values roll from there. */
  passed: number;
}

/**
 * Beside a vertical timeline: the times along it, and the day, month and
 * year in the middle of the view. The times take the place of the
 * gridlines' labels, which are there when the times aren't: something
 * always says what the lines mark. Zooming fades the columns in and out, and
 * their widths go along, so that nothing jumps.
 *
 * Each column is one control. Dragging it and the arrow keys move the
 * timeline, and a click on a value goes there.
 */
export function TimeColumns({ id, levels, view, onMoveBy, onMoveTo }: TimeColumnsProps) {
  const { startMs, endMs, lengthPx, direction, timeZone } = view;
  const rootRef = useRef<HTMLDivElement>(null);
  const sampleRef = useRef<HTMLSpanElement>(null);
  const size = useTextSize(rootRef, sampleRef);
  const texts = useMemo(() => labelTexts(timeZone), [timeZone]);
  const times = useMemo(() => timesOnly(texts), [texts]);
  const strengthOf = useLabelStrength(levels);
  const middle = (startMs + endMs) / 2;
  const middleDay = texts.fullDate(middle);

  /** Its lines of text. The year is with the month in the middle, as it has
   * no column then, and the month with the day if that has none. */
  const lines = (unit: DateUnit, ms: number, inMiddle: boolean, months = true): string[] => {
    if (unit === "day") return [texts.dayOfMonth(ms), texts.weekday(ms), ...(inMiddle && !months ? [texts.month(ms)] : [])];
    if (unit === "year") return [texts.year(ms)];
    return inMiddle ? [texts.month(ms), texts.year(ms)] : [texts.month(ms)];
  };
  // Wide enough for any value, so a column keeps its width.
  const widths = useMemo(() => {
    const longest = { time: longestTexts(times, size.width).time, labels: 0, day: 0, month: 0, year: 0 };
    for (let i = 0; i < 84; i++) {
      const ms = Date.UTC(2027, i % 12, 20 + (i % 7), 12);
      for (const unit of ["day", "month", "year"] as const) {
        // The one in the middle is bold.
        for (const text of lines(unit, ms, true, false)) longest[unit] = Math.max(longest[unit], size.width(text) * 1.1);
      }
    }
    for (const column of ["time", "day", "month", "year"] as const) {
      longest[column] = Math.ceil(longest[column]) + 2 * LABEL_SPACE_PX;
    }
    longest.labels = stripWidth(texts, size.width);
    return longest;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texts, times, size]);

  const [frameWidth, setFrameWidth] = useState(Infinity);
  useLayoutEffect(() => {
    const frame = rootRef.current?.parentElement;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const measure = () => setFrameWidth(frame.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  const folded = monthGoesWithDay(widths, frameWidth - HANDLE_PX);
  const alone = labelsStandAlone(widths, frameWidth - HANDLE_PX);

  const fades = columnFades((endMs - startMs) / lengthPx);
  const fadeOf = useTextFade(fades);
  /** From 0 to 1: how far in a column is. */
  const there = (column: "time" | "day" | "month") => Math.min(1, fadeOf(column) / READABLE_TEXT);
  const time = there("time");
  const day = there("day");
  const month = there("month");
  // What takes the place of another comes as that goes.
  const units: { unit: DateUnit; share: number }[] = alone
    ? [{ unit: "day", share: time }]
    : [
        { unit: "day", share: day },
        { unit: "month", share: folded ? Math.min(month, 1 - day) : month },
        { unit: "year", share: 1 - month },
      ];

  const shown: TimeColumnId[] = [
    ...(time > 0 ? (["time"] as const) : []),
    ...units.filter(({ share }) => share > 0).map(({ unit }) => unit),
  ];
  // A column that goes while it has focus passes it on.
  const focusedRef = useRef<TimeColumnId | null>(null);
  useLayoutEffect(() => {
    if (!focusedRef.current || shown.includes(focusedRef.current)) return;
    focusedRef.current = null;
    const next =
      rootRef.current?.querySelector<HTMLElement>("[role=spinbutton]") ??
      rootRef.current?.parentElement?.querySelector<HTMLElement>(".time-handle");
    next?.focus({ preventScroll: true });
  });

  const forward = direction === "forward";
  const dragRef = useRef<ColumnDrag | null>(null);
  const [rolling, setRolling] = useState<{ column: TimeColumnId; passed: number } | null>(null);
  const passedOf = (unit: DateUnit): { passed: number; lengthMs: number } => {
    const [, from, to] = valuesAround(unit, middle, timeZone, 1);
    return { passed: (middle - from!.ms) / (to!.ms - from!.ms), lengthMs: to!.ms - from!.ms };
  };

  function press(e: React.PointerEvent, column: TimeColumnId) {
    if (e.button !== 0 || !e.isPrimary) return;
    // From the start, or letting go outside the column would go unnoticed.
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      column,
      startX: e.clientX,
      startY: e.clientY,
      y: e.clientY,
      at: e.timeStamp,
      moved: false,
      down: true,
      passed: column === "time" ? 0 : passedOf(column).passed,
    };
  }

  function drag(e: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag?.down) return;
    if (e.buttons === 0) {
      // It was let go where this didn't hear of it.
      dragRef.current = null;
      setRolling(null);
      return;
    }
    // A finger on the times scrolls the page, as there is nowhere else for
    // that beside open columns. The timeline next to them moves the same way.
    if (drag.column === "time" && e.pointerType === "touch") return;
    if (!drag.moved) {
      if (isClick(e.clientX - drag.startX, e.clientY - drag.startY, e.pointerType)) return;
      drag.moved = true;
      setRolling({ column: drag.column, passed: drag.passed });
    }
    const down = e.clientY - drag.y;
    const msPerPx =
      drag.column === "time" ? (endMs - startMs) / lengthPx : passedOf(drag.column).lengthMs / heightOf(2);
    onMoveBy(limitedDrag(drag.column, down * msPerPx * (forward ? -1 : 1), e.timeStamp - drag.at));
    drag.y = e.clientY;
    drag.at = e.timeStamp;
  }

  /** Goes to the value that was clicked, so that the view begins with it. */
  function click(e: React.MouseEvent, column: TimeColumnId) {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.moved) return;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const start =
      column === "time"
        ? marks.find((mark) => {
            const middleOfText = mark.start + size.lineHeight / 2;
            return Math.abs((forward ? y : lengthPx - y) - middleOfText) <= Math.max(12, size.lineHeight / 2);
          })?.ms
        : valuesAround(column, middle, timeZone, NEIGHBOURS).find(({ offset }) => {
            const { top, height } = placeOf(column, offset);
            return y >= top && y < top + height;
          })?.ms;
    if (start !== undefined) onMoveTo(start + (endMs - startMs) / 2);
  }

  function arrow(e: React.KeyboardEvent, column: TimeColumnId) {
    if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    // To the value that is drawn there.
    const by = (e.key === "ArrowDown") === forward ? 1 : -1;
    if (column === "time") {
      const finest = GRID_LEVELS.find((level) => marks.some((mark) => mark.level === level.id));
      onMoveBy(by * Math.min(finest?.ms ?? Infinity, 6 * 60 * 60_000));
    } else onMoveTo(unitsLater(column, middle, by, timeZone));
  }

  const local = Temporal.Instant.fromEpochMilliseconds(Math.floor(middle)).toZonedDateTimeISO(timeZone);
  const spoken: Record<TimeColumnId, { now: number; text: string }> = {
    time: { now: local.hour * 60 + local.minute, text: `${texts.time(middle)}, ${texts.fullDate(middle)}` },
    day: { now: local.day, text: texts.fullDate(middle) },
    month: { now: local.month, text: texts.fullMonth(middle) },
    year: { now: local.year, text: texts.year(middle) },
  };
  const control = (column: TimeColumnId) => ({
    role: "spinbutton",
    tabIndex: 0,
    "aria-label": NAMES[column],
    "aria-valuenow": spoken[column].now,
    "aria-valuetext": spoken[column].text,
    "data-column": column,
    onFocus: () => (focusedRef.current = column),
    onBlur: () => (focusedRef.current = null),
    onKeyDown: (e: React.KeyboardEvent) => arrow(e, column),
    onPointerDown: (e: React.PointerEvent) => press(e, column),
    onPointerMove: drag,
    onPointerUp: () => {
      if (dragRef.current) dragRef.current.down = false;
      setRolling(null);
    },
    onPointerCancel: () => {
      dragRef.current = null;
      setRolling(null);
    },
    onClick: (e: React.MouseEvent) => click(e, column),
  });

  const heightOf = (count: number) => count * size.lineHeight + 2 * LABEL_SPACE_PX;
  /** Where a value is drawn. While its column is dragged they roll along. */
  const placeOf = (unit: DateUnit, offset: number): { top: number; height: number } => {
    // The one in the middle can be taller than the others.
    const middleHeight = heightOf(unit === "day" && folded ? 3 : 2);
    const height = offset === 0 ? middleHeight : heightOf(2);
    const away = offset === 0 ? 0 : (middleHeight - height) / 2 + Math.abs(offset) * height;
    const rolled =
      rolling?.column === unit && motionAllowed() ? (rolling.passed - passedOf(unit).passed) * heightOf(2) : 0;
    return { top: (lengthPx - height) / 2 + (Math.sign(offset) * away + rolled) * (forward ? 1 : -1), height };
  };
  const marks = time > 0
    ? placeLabels(
        levels,
        view,
        times,
        strengthOf,
        () => size.lineHeight,
        longestTexts(times, () => size.lineHeight),
        null
      ).labels
    : [];

  return (
    <div id={id} ref={rootRef} className="time-columns" role="group" aria-label="Date and time in view">
      <p className="visually-hidden" data-testid="day-in-view">
        Earliest day in view: {texts.fullDate(startMs)}. In the middle: {middleDay}.
      </p>
      <span ref={sampleRef} className="timeline-label-sample" aria-hidden="true">
        0
      </span>
      <div className="time-slot" style={{ width: widths.labels + (widths.time - widths.labels) * time }}>
        {time < 1 && (
          <div className="time-labels" style={{ opacity: 1 - time }}>
            <TimelineLabels levels={levels} view={view} axis="vertical" saysDay={false} />
          </div>
        )}
        {time > 0 && (
          <div
            className="time-column"
            style={{ width: widths.time, opacity: time }}
            {...control("time")}
          >
            <TimelineGrid levels={levels} axis="vertical" depth={widths.time} />
            {marks.map(({ ms, text, start, strength }) => (
              <span
                key={ms}
                aria-hidden="true"
                className="time-column-mark"
                data-ms={ms}
                style={{ [direction === "forward" ? "top" : "bottom"]: start, opacity: strength }}
              >
                {text}
              </span>
            ))}
          </div>
        )}
      </div>
      {units
        .filter(({ share }) => share > 0)
        .map(({ unit, share }) => (
          <div key={unit} className="time-slot" style={{ width: widths[unit] * share }}>
            <div className="time-column" style={{ width: widths[unit], opacity: share }} {...control(unit)}>
              {valuesAround(unit, middle, timeZone, NEIGHBOURS).map(({ ms, offset }) => {
                const text = lines(unit, ms, offset === 0, !folded);
                return (
                  <span
                    key={ms}
                    aria-hidden="true"
                    className={`time-column-value${offset === 0 ? " time-column-middle" : ""}`}
                    style={placeOf(unit, offset)}
                  >
                    {text.map((line) => (
                      <span key={line}>{line}</span>
                    ))}
                  </span>
                );
              })}
            </div>
          </div>
        ))}
    </div>
  );
}
