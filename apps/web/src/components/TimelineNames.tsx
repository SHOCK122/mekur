import type { ReactNode } from "react";
import type { NamePlacement } from "../lib/timelineNames.js";

/** Between the events and the names, where lines run from the height of a
 * start to that of its name. */
const GUTTER_PX = 20;

/** Where a 1px line at a start is sharp, and still inside the view. */
export function lineAt(startPx: number, length: number): number {
  return Math.min(Math.round(startPx), length - 1) + 0.5;
}

interface TimelineNamesProps {
  /** Every name, in an order that never changes: moving a focused element
   * in the page would drop its focus. */
  names: { id: string; name: ReactNode }[];
  /** Where names are drawn. One that isn't in here had no room: it is there
   * for screen readers and the keyboard, and gets room once focused. */
  placed: ReadonlyMap<string, NamePlacement>;
  nameHeight: number;
  /** The size of the view along time. */
  length: number;
  /** The side the base is on. The names are on the other side of the
   * events. */
  base: "left" | "right";
  /** How far from the base the names begin. */
  offset: number;
  width: number;
  /** Events scroll by underneath, so they are covered. */
  covering: boolean;
}

/** The names beside a vertical timeline, each joined by a line to where its
 * event starts. The part of a line that crosses the stack is drawn there. */
export function TimelineNames({ names, placed, nameHeight, length, base, offset, width, covering }: TimelineNamesProps) {
  const [near, far] = base === "left" ? [0, GUTTER_PX] : [GUTTER_PX, 0];
  return (
    <div
      className={`timeline-names names-from-${base}${covering ? " timeline-names-covering" : ""}`}
      style={{ [base]: offset, width, height: length }}
    >
      <svg className="name-lines" width={GUTTER_PX} height={length} aria-hidden="true">
        <path
          d={[...placed.values()]
            .map(({ top, startPx }) => `M${near} ${lineAt(startPx, length)}L${far} ${top + nameHeight / 2}`)
            .join("")}
        />
      </svg>
      {names.map(({ id, name }) => {
        const at = placed.get(id);
        // Shown in full, a long name takes more lines, away from the
        // nearest end of the view.
        const upwards = at !== undefined && at.top > length / 2;
        return (
          <div
            key={id}
            className={at ? "timeline-name" : "timeline-name timeline-name-left-out"}
            style={
              at && {
                // Moved rather than positioned, which costs no layout while
                // panning.
                transform: `translateY(${at.top}px)${upwards ? ` translateY(calc(${nameHeight}px - 100%))` : ""}`,
                minHeight: nameHeight,
              }
            }
          >
            {name}
          </div>
        );
      })}
    </div>
  );
}
