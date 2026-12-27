import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLabelStrength } from "../hooks/useLabelStrength.js";
import type { Orientation } from "../lib/timeline.js";
import type { GridLevelLines, GridView } from "../lib/timelineGrid.js";
import { LABEL_SPACE_PX, labelTexts, longestTexts, placeLabels } from "../lib/timelineLabels.js";
import { TimelineGrid } from "./TimelineGrid.js";

interface TimelineLabelsProps {
  levels: GridLevelLines[];
  view: GridView;
  axis: Orientation["axis"];
}

interface TextSize {
  /** A text's width in px. */
  width: (text: string) => number;
  lineHeight: number;
}

/** Text sizes in the strip's font. Drawing text on a canvas is not needed
 * to measure it, so this never lays the page out. */
function textSize(element: HTMLElement | null): TextSize {
  const style = element ? getComputedStyle(element) : null;
  const fontPx = parseFloat(style?.fontSize ?? "") || 12;
  const lineHeight = Math.ceil(parseFloat(style?.lineHeight ?? "") || fontPx * 1.3);
  const context =
    typeof CanvasRenderingContext2D === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!style || !context) return { width: (text) => Math.ceil(text.length * fontPx * 0.62), lineHeight };
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const known = new Map<string, number>();
  return {
    width: (text) => {
      let width = known.get(text);
      if (width === undefined) {
        if (known.size >= 1000) known.clear();
        width = Math.ceil(context.measureText(text).width);
        known.set(text, width);
      }
      return width;
    },
    lineHeight,
  };
}

/**
 * The strip along the edge opposite the base that says what the gridlines
 * mark. It is outside the scrolling part, so labels stay put, and never
 * cover an event. When no label says which day it is, the earliest day in
 * view is pinned where time begins. Screen readers get that day as text and
 * skip the rest.
 */
export function TimelineLabels({ levels, view, axis }: TimelineLabelsProps) {
  const { startMs, direction, timeZone } = view;
  const stripRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<TextSize>(() => textSize(null));
  const texts = useMemo(() => labelTexts(timeZone), [timeZone]);
  const strengthOf = useLabelStrength(levels);
  const horizontal = axis === "horizontal";

  // Measured again when the text size changes, which resizes the sample.
  const sampleRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const measure = () => setSize(textSize(stripRef.current));
    measure();
    if (typeof ResizeObserver === "undefined" || !sampleRef.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(sampleRef.current);
    return () => observer.disconnect();
  }, []);

  const measure = horizontal ? size.width : () => size.lineHeight;
  const longest = useMemo(() => longestTexts(texts, measure), [texts, size, horizontal]);
  // Wide enough for any label, so it keeps one width while the view moves.
  const stripWidth = useMemo(
    () => (horizontal ? 0 : Math.max(...Object.values(longestTexts(texts, size.width))) + 2 * LABEL_SPACE_PX),
    [texts, size, horizontal]
  );
  // Beside a vertical timeline there is little width, so it takes two lines.
  const pin = horizontal ? [texts.date(startMs)] : [texts.day(startMs), texts.monthAndYear(startMs)];
  const { labels, pinned } = placeLabels(
    levels,
    view,
    texts,
    strengthOf,
    measure,
    longest,
    horizontal ? size.width(pin[0]!) : size.lineHeight * pin.length
  );

  const forward = direction === "forward";
  const edge = horizontal ? (forward ? "left" : "right") : forward ? "top" : "bottom";
  return (
    <>
      <p className="visually-hidden" data-testid="day-in-view">
        Earliest day in view: {texts.fullDate(startMs)}
      </p>
      <div
        ref={stripRef}
        className="timeline-labels"
        style={horizontal ? undefined : { width: stripWidth }}
        aria-hidden="true"
        data-testid="timeline-labels"
      >
        <span ref={sampleRef} className="timeline-label-sample">
          0
        </span>
        <TimelineGrid levels={levels} axis={axis} depth={horizontal ? size.lineHeight * 2 : stripWidth} />
        {labels.map(({ ms, level, text, start, strength }) => (
          <span
            key={ms}
            className="timeline-label"
            data-level={level}
            style={{ [edge]: start, opacity: strength }}
          >
            {text}
          </span>
        ))}
        {pinned && (
          <span className="timeline-label timeline-label-pinned" style={{ [edge]: LABEL_SPACE_PX }}>
            {pin.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </span>
        )}
      </div>
    </>
  );
}
