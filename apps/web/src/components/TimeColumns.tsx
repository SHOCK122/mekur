import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLabelStrength, useTextFade } from "../hooks/useLabelStrength.js";
import { useTextSize } from "../hooks/useTextSize.js";
import { columnFades, labelsStandAlone, monthGoesWithDay, valuesAround, type DateUnit } from "../lib/timeColumns.js";
import type { GridLevelLines, GridView } from "../lib/timelineGrid.js";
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
}

/**
 * Beside a vertical timeline: the times along it, and the day, month and
 * year in the middle of the view. The times take the place of the
 * gridlines' labels, which are there when the times aren't: something
 * always says what the lines mark. Zooming fades the columns in and out, and
 * their widths go along, so that nothing jumps. Screen readers get the date
 * as text instead.
 */
export function TimeColumns({ id, levels, view }: TimeColumnsProps) {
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

  const heightOf = (count: number) => count * size.lineHeight + 2 * LABEL_SPACE_PX;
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
            data-column="time"
            style={{ width: widths.time, opacity: time }}
            aria-hidden="true"
          >
            <TimelineGrid levels={levels} axis="vertical" depth={widths.time} />
            {marks.map(({ ms, text, start, strength }) => (
              <span
                key={ms}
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
          <div key={unit} className="time-slot" style={{ width: widths[unit] * share }} aria-hidden="true">
            <div className="time-column" data-column={unit} style={{ width: widths[unit], opacity: share }}>
              {valuesAround(unit, middle, timeZone, NEIGHBOURS).map(({ ms, offset }) => {
                const text = lines(unit, ms, offset === 0, !folded);
                const height = heightOf(offset === 0 ? Math.max(2, text.length) : 2);
                // The one in the middle can be taller than the others.
                const middleHeight = heightOf(unit === "day" && folded ? 3 : 2);
                const away = offset === 0 ? 0 : (middleHeight - height) / 2 + Math.abs(offset) * height;
                const down = (direction === "forward") === offset > 0 ? 1 : -1;
                return (
                  <span
                    key={ms}
                    className={`time-column-value${offset === 0 ? " time-column-middle" : ""}`}
                    style={{ height, top: (lengthPx - height) / 2 + down * away }}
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
