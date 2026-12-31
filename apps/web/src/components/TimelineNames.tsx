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
  names: {
    id: string;
    name: ReactNode;
    /** The one in the middle of a rolodex. */
    current?: boolean;
    /** Where it would be, in a rolodex, if there were room. */
    hiddenAt?: number;
  }[];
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
  /** Whether scrolling and dragging the names moves them. */
  rolodex: boolean;
  moving: boolean;
  onOver: (over: boolean) => void;
  onFocusInside: (inside: boolean) => void;
}

/** The names beside a vertical timeline, each joined by a line to where its
 * event starts. The part of a line that crosses the stack is drawn there. */
export function TimelineNames({ names, placed, nameHeight, length, base, offset, width, covering, rolodex, moving, onOver, onFocusInside }: TimelineNamesProps) {
  const [near, far] = base === "left" ? [0, GUTTER_PX] : [GUTTER_PX, 0];
  return (
    <div
      className={`timeline-names names-from-${base}${covering ? " timeline-names-covering" : ""}${
        rolodex ? " timeline-names-rolodex" : ""
      }${moving ? " timeline-names-moving" : ""}`}
      style={{ [base]: offset, width, height: length }}
      {...(rolodex && { role: "group", "aria-label": "Events in time order" })}
      onPointerEnter={(e) => onOver(e.pointerType === "mouse")}
      onPointerLeave={() => onOver(false)}
      // A press would focus the name, which moves it to the middle and so
      // away from under the pointer.
      onMouseDown={(e) => rolodex && e.preventDefault()}
      onFocus={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onFocusInside(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onFocusInside(false);
      }}
    >
      <svg className="name-lines" width={GUTTER_PX} height={length} aria-hidden="true">
        <path
          d={[...placed.values()]
            .map(({ top, startPx }) => `M${near} ${lineAt(startPx, length)}L${far} ${top + nameHeight / 2}`)
            .join("")}
        />
      </svg>
      {names.map(({ id, name, current, hiddenAt }) => {
        const at = placed.get(id);
        // Shown in full, a long name takes more lines, away from the
        // nearest end of the view.
        const upwards = at !== undefined && at.top > length / 2;
        return (
          <div
            key={id}
            className={`timeline-name${at ? "" : " timeline-name-left-out"}${current ? " timeline-name-current" : ""}`}
            style={
              at
                ? {
                    // Moved rather than positioned, which costs no layout
                    // while panning.
                    transform: `translateY(${at.top}px)${upwards ? ` translateY(calc(${nameHeight}px - 100%))` : ""}`,
                    minHeight: nameHeight,
                  }
                : hiddenAt !== undefined
                  ? // So that focusing it doesn't scroll the page elsewhere.
                    { transform: `translateY(${Math.max(0, Math.min(length - nameHeight, hiddenAt))}px)` }
                  : undefined
            }
          >
            {name}
          </div>
        );
      })}
    </div>
  );
}
