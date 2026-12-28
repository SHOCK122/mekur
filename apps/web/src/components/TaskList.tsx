import { memo, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { rowTimes, type Day, type GoalRow, type ListRow, type TaskRow } from "../lib/taskList.js";

export interface TaskListHandle {
  /** Focuses the row last used, or what is nearest to it now. */
  focus: () => void;
  /** Focuses this event's row. */
  show: (eventId: string) => void;
}

interface TaskListProps {
  ref?: Ref<TaskListHandle>;
  day: Day;
  /** What is on in `day`. */
  tasks: TaskRow[];
  goals: GoalRow[];
  onOpen: (row: ListRow, origin: DOMRect) => void;
}

/** A row, and where it was in the list. */
interface At {
  key: string;
  eventId: string;
  index: number;
}

/** Where a row is now. If it is gone, the same event's first row, as when a
 * whole series moved, or else the row that took its place. */
function nearestRow(rows: ListRow[], at: At): number {
  const same = rows.findIndex((row) => row.key === at.key);
  if (same >= 0) return same;
  const sameEvent = rows.findIndex((row) => row.eventId === at.eventId);
  return sameEvent >= 0 ? sameEvent : Math.min(at.index, rows.length - 1);
}

/**
 * What is on today, and the goals. One Tab stop: the arrow keys, Home and End
 * move within it, so Tab gets from the list to the timeline however long the list is.
 */
export function TaskList({ ref, day, tasks, goals, onOpen }: TaskListProps) {
  const headingId = useId();
  const helpId = useId();
  const goalsId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  /** The row last focused, and where it was, for when it goes. */
  const [current, setCurrent] = useState<At | null>(null);
  const hasFocusRef = useRef(false);

  const { dateText, timeOf } = useMemo(
    () => ({
      dateText: new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(day.start),
      timeOf: rowTimes(day),
    }),
    [day]
  );

  const rows = useMemo<ListRow[]>(() => [...tasks, ...goals], [tasks, goals]);
  const stop = current ? nearestRow(rows, current) : 0;

  function focusRow(index: number, options?: FocusOptions) {
    const row = sectionRef.current?.querySelectorAll<HTMLElement>("li button")[index];
    (row ?? sectionRef.current)?.focus(options);
  }
  useImperativeHandle(ref, () => ({
    focus: () => focusRow(stop),
    show: (eventId) => {
      const index = rows.findIndex((row) => row.eventId === eventId);
      if (index >= 0) focusRow(index);
    },
  }));

  // A row that was put elsewhere in the page may have lost its focus. One
  // that is gone leaves it to the row that took its place.
  useLayoutEffect(() => {
    if (hasFocusRef.current && !sectionRef.current?.contains(document.activeElement)) {
      focusRow(stop, { preventScroll: true });
    }
  });

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const last = rows.length - 1;
    const to = { ArrowDown: Math.min(stop + 1, last), ArrowUp: Math.max(stop - 1, 0), Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    focusRow(to);
  }

  const draw = (row: ListRow, index: number) => (
    <Row
      key={row.key}
      row={row}
      index={index}
      time={row.kind === "task" ? timeOf(row) : null}
      tabbable={index === stop}
      onFocus={setCurrent}
      onOpen={onOpen}
    />
  );

  return (
    <section
      ref={sectionRef}
      className="task-list"
      aria-labelledby={headingId}
      aria-describedby={rows.length > 1 ? helpId : undefined}
      tabIndex={-1}
      onFocus={() => (hasFocusRef.current = true)}
      onBlur={(e) => {
        // Not when only the window lost focus.
        if (document.activeElement !== e.target) hasFocusRef.current = false;
      }}
    >
      <h2 id={headingId}>
        Today<span className="task-list-date">, {dateText}</span>
      </h2>
      {rows.length > 1 && (
        <p id={helpId} className="visually-hidden">
          Use the up and down arrow keys to move through the list.
        </p>
      )}
      {tasks.length === 0 && <p className="task-list-empty">Nothing on today.</p>}
      {rows.length > 0 && (
        <div className="task-list-rows" onKeyDown={handleKeyDown}>
          {/* The role is said again because Safari drops it from a list
              without bullets. */}
          {tasks.length > 0 && (
            <ul role="list" aria-labelledby={headingId}>
              {tasks.map(draw)}
            </ul>
          )}
          {goals.length > 0 && (
            <>
              <h3 id={goalsId}>Goals</h3>
              <ul role="list" aria-labelledby={goalsId}>
                {goals.map((row, index) => draw(row, tasks.length + index))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

interface RowProps {
  row: ListRow;
  index: number;
  /** Null for what has none. */
  time: string | null;
  tabbable: boolean;
  onFocus: (at: At) => void;
  onOpen: TaskListProps["onOpen"];
}

const occurrenceOf = (row: ListRow) => (row.kind === "task" ? row.recurrenceId.getTime() : null);

const Row = memo(
  function Row({ row, index, time, tabbable, onFocus, onOpen }: RowProps) {
    return (
      <li>
        <button
          type="button"
          tabIndex={tabbable ? 0 : -1}
          onFocus={() => onFocus({ key: row.key, eventId: row.eventId, index })}
          onClick={(e) => {
            // Safari doesn't focus a button that is clicked, and focus has to
            // come back to this row.
            e.currentTarget.focus();
            onOpen(row, e.currentTarget.getBoundingClientRect());
          }}
        >
          {time !== null && (
            <span className="task-list-time">
              {time}
              <span className="visually-hidden">, </span>
            </span>
          )}
          <span className="task-list-title">{row.title?.trim() ? row.title : "Untitled event"}</span>
        </button>
      </li>
    );
  },
  // Rows are made anew whenever any event changes.
  (a, b) =>
    a.row.key === b.row.key &&
    a.row.title === b.row.title &&
    a.index === b.index &&
    a.time === b.time &&
    a.tabbable === b.tabbable &&
    // `onOpen` differs every time, but does the same for the same occurrence.
    occurrenceOf(a.row) === occurrenceOf(b.row)
);
