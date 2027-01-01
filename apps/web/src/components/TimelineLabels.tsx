import { useMemo, useRef } from "react";
import { useLabelStrength } from "../hooks/useLabelStrength.js";
import { useTextSize } from "../hooks/useTextSize.js";
import type { Orientation } from "../lib/timeline.js";
import type { GridLevelLines, GridView } from "../lib/timelineGrid.js";
import { LABEL_SPACE_PX, labelTexts, longestTexts, placeLabels, stripWidth } from "../lib/timelineLabels.js";
import { TimelineGrid } from "./TimelineGrid.js";

interface TimelineLabelsProps {
  levels: GridLevelLines[];
  view: GridView;
  axis: Orientation["axis"];
  /** Whether screen readers get the day from here. */
  saysDay?: boolean;
}

/**
 * The strip along the edge opposite the base that says what the gridlines
 * mark. It is outside the scrolling part, so labels stay put, and never
 * cover an event. When no label says which day it is, the earliest day in
 * view is pinned where time begins. Screen readers get that day as text and
 * skip the rest.
 */
export function TimelineLabels({ levels, view, axis, saysDay = true }: TimelineLabelsProps) {
  const { startMs, direction, timeZone } = view;
  const stripRef = useRef<HTMLDivElement>(null);
  const sampleRef = useRef<HTMLSpanElement>(null);
  const size = useTextSize(stripRef, sampleRef);
  const texts = useMemo(() => labelTexts(timeZone), [timeZone]);
  const strengthOf = useLabelStrength(levels);
  const horizontal = axis === "horizontal";

  const measure = horizontal ? size.width : () => size.lineHeight;
  const longest = useMemo(() => longestTexts(texts, measure), [texts, size, horizontal]);
  // Wide enough for any label, so it keeps one width while the view moves.
  const width = useMemo(() => (horizontal ? 0 : stripWidth(texts, size.width)), [texts, size, horizontal]);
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
      {saysDay && (
        <p className="visually-hidden" data-testid="day-in-view">
          Earliest day in view: {texts.fullDate(startMs)}
        </p>
      )}
      <div
        ref={stripRef}
        className="timeline-labels"
        style={horizontal ? undefined : { width }}
        aria-hidden="true"
        data-testid="timeline-labels"
      >
        <span ref={sampleRef} className="timeline-label-sample">
          0
        </span>
        <TimelineGrid levels={levels} axis={axis} depth={horizontal ? size.lineHeight * 2 : width} />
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
