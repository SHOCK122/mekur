import { memo } from "react";
import type { GridLevelLines } from "../lib/timelineGrid.js";
import type { Axis } from "../lib/timeline.js";

interface TimelineGridProps {
  levels: GridLevelLines[];
  axis: Axis;
  /** How far the lines reach across the stack, in px. */
  depth: number;
}

/** Puts a line's edge on a device pixel, so its thickness looks the same
 * wherever the view is. */
function onPixel(position: number, width: number): number {
  const ratio = window.devicePixelRatio || 1;
  return Math.round((position - width / 2) * ratio) / ratio + width / 2;
}

/**
 * The timeline's gridlines, behind the events. Decorative: they take no
 * input, and screen readers skip them. One path per level, however many
 * lines it has.
 */
export const TimelineGrid = memo(function TimelineGrid({ levels, axis, depth }: TimelineGridProps) {
  return (
    <svg className="timeline-grid" aria-hidden="true" data-testid="timeline-grid">
      {levels.map(({ level, strength, width, shade, lines }) => (
        <path
          key={level.id}
          className="grid-line"
          data-level={level.id}
          strokeWidth={width}
          opacity={strength * shade}
          d={lines
            .map(({ position }) => {
              const at = onPixel(position, width);
              return axis === "horizontal" ? `M${at} 0V${depth}` : `M0 ${at}H${depth}`;
            })
            .join("")}
        />
      ))}
    </svg>
  );
});
