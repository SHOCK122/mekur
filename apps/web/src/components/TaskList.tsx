import { memo, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { VIEW_ONLY } from "../lib/checkoffs.js";
import { countText, doneKey, rowTimes, type Day, type DoneRow, type GoalRow, type ListRow, type TaskRow } from "../lib/taskList.js";

export interface TaskListHandle {
  /** Focuses the row last used, or what is nearest to it now. */
  focus: () => void;
  /** Focuses the row with this key, if it can be seen. */
  show: (key: string) => boolean;
}

interface TaskListProps {
  ref?: Ref<TaskListHandle>;
  day: Day;
  /** What is on in `day`. */
  tasks: TaskRow[];
  goals: GoalRow[];
  /** What was checked off. Shown on request. */
  done?: DoneRow[];
  /** Whether something that was on in `day` is among those. */
  doneToday?: boolean;
  /** How many events from earlier days aren't done, which aren't listed. */
  pastEvents?: number;
  /** Checks a row off, or undoes that. Also called when the person may not,
   * to say why. */
  onCheck?: (row: ListRow, done: boolean) => void;
  /** About what was just checked off. */
  children?: ReactNode;
  onOpen: (row: ListRow, origin: DOMRect) => void;
}

/** A row, and where it was in the list. */
interface At {
  key: string;
  eventId: string;
  done: boolean;
  /** Among those that are done, or those that are not. */
  index: number;
}

/** Where a row is now. If it is gone, the same event's first row, as when a
 * whole series moved, or else the row that took its place. `checked` is
 * whether it went because it was checked off, or no longer is. */
function nearestRow(rows: ListRow[], at: At, checked: boolean): number {
  const same = rows.findIndex((row) => row.key === at.key);
  if (same >= 0) return same;
  const sameEvent = checked
    ? -1
    : rows.findIndex((row) => row.eventId === at.eventId && (row.kind === "done") === at.done);
  if (sameEvent >= 0) return sameEvent;
  // Counted within its part of the list: the other one may have grown.
  const firstDone = rows.findIndex((row) => row.kind === "done");
  const start = at.done && firstDone >= 0 ? firstDone : 0;
  const end = !at.done && firstDone > 0 ? firstDone : rows.length;
  return Math.min(start + at.index, end - 1);
}

/**
 * What is on today, the goals, and what is done. Only one row can be reached
 * with Tab, its checkbox first: the arrow keys, Home and End move between rows, so Tab gets from the list to the timeline however long the list is.
 */
export function TaskList({
  ref,
  day,
  tasks,
  goals,
  done = [],
  doneToday = false,
  pastEvents = 0,
  onOpen,
  onCheck = () => {},
  children,
}: TaskListProps) {
  const headingId = useId();
  const helpId = useId();
  const goalsId = useId();
  const doneId = useId();
  const viewOnlyId = useId();
  const [doneOpen, setDoneOpen] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  /** The row last focused, and where it was, for when it goes. */
  const [current, setCurrent] = useState<At | null>(null);
  const hasFocusRef = useRef(false);
  /** Whether that was on its checkbox, where moving on stays. */
  const onCheckboxRef = useRef(false);

  const { dateText, timeOf, dateOf, startOf } = useMemo(
    () => ({
      dateText: new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(day.start),
      timeOf: rowTimes(day),
      startOf: (date: Date) => date.toLocaleTimeString(undefined, { timeStyle: "short" }),
      dateOf: (date: Date) =>
        date.toLocaleDateString(undefined, {
          day: "numeric",
          month: "short",
          ...(date.getFullYear() === day.start.getFullYear() ? {} : { year: "numeric" }),
        }),
    }),
    [day]
  );

  const rows = useMemo<ListRow[]>(
    () => [...tasks, ...goals, ...(doneOpen ? done : [])],
    [tasks, goals, done, doneOpen]
  );
  const isChecked = (at: At) =>
    at.done ? [...tasks, ...goals].some((row) => doneKey(row.key) === at.key) : done.some((row) => row.key === doneKey(at.key));
  const stop = current ? nearestRow(rows, current, isChecked(current)) : 0;

  function focusRow(index: number, options?: FocusOptions) {
    const row = sectionRef.current?.querySelectorAll("li")[index];
    const checkbox = onCheckboxRef.current ? row?.querySelector("input") : null;
    (checkbox ?? row?.querySelector("button") ?? sectionRef.current)?.focus(options);
  }
  useImperativeHandle(ref, () => ({
    focus: () => focusRow(stop),
    show: (key) => {
      const index = rows.findIndex((row) => row.key === key);
      onCheckboxRef.current = false;
      if (index >= 0) focusRow(index);
      return index >= 0;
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
    if (!(e.target as HTMLElement).closest("li")) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const last = rows.length - 1;
    const to = { ArrowDown: Math.min(stop + 1, last), ArrowUp: Math.max(stop - 1, 0), Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    focusRow(to);
  }

  // Of something that is on more than once, the time tells which one it is.
  const several = useMemo(() => {
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const { eventId } of [...tasks, ...done]) (seen.has(eventId) ? twice : seen).add(eventId);
    return twice;
  }, [tasks, done]);
  const timeText = (row: ListRow): string | null => {
    if (row.kind === "task") return row.carried ? dateOf(row.start) : timeOf(row);
    if (row.kind === "goal" || !row.start) return null;
    return row.start >= day.start && row.start < day.end ? startOf(row.start) : dateOf(row.start);
  };

  const draw = (row: ListRow, index: number) => (
    <Row
      key={row.key}
      row={row}
      index={row.kind === "done" ? index - tasks.length - goals.length : index}
      time={timeText(row)}
      which={several.has(row.eventId) && row.kind !== "goal" && row.start ? startOf(row.start) : null}
      tabbable={index === stop}
      onFocus={setCurrent}
      viewOnlyId={viewOnlyId}
      onOpen={onOpen}
      onCheck={onCheck}
    />
  );

  return (
    <section
      ref={sectionRef}
      className="task-list"
      aria-labelledby={headingId}
      aria-describedby={rows.length > 1 ? helpId : undefined}
      tabIndex={-1}
      onFocus={(e) => {
        hasFocusRef.current = true;
        if (e.target.closest("li")) onCheckboxRef.current = e.target instanceof HTMLInputElement;
      }}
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
      {tasks.length === 0 && <p className="task-list-empty">{doneToday ? "Nothing left today." : "Nothing on today."}</p>}
      <span id={viewOnlyId} hidden>
        {VIEW_ONLY}
      </span>
      {rows.length + done.length > 0 && (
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
          {done.length > 0 && (
            <>
              <h3 className="task-list-done">
                <button
                  type="button"
                  aria-expanded={doneOpen}
                  aria-controls={doneOpen ? doneId : undefined}
                  onClick={() => setDoneOpen(!doneOpen)}
                >
                  <span aria-hidden="true">{doneOpen ? "▾" : "▸"}</span> Done ({done.length})
                </button>
              </h3>
              {doneOpen && (
                <ul id={doneId} role="list" aria-label="Done">
                  {done.map((row, index) => draw(row, tasks.length + goals.length + index))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
      {pastEvents > 0 && (
        <p className="task-list-past">
          {pastEvents} past {pastEvents === 1 ? "event" : "events"} not done
        </p>
      )}
      {children}
    </section>
  );
}

interface RowProps {
  row: ListRow;
  index: number;
  /** Null for what has none. */
  time: string | null;
  /** Which one it is, when there are several. */
  which: string | null;
  tabbable: boolean;
  viewOnlyId: string;
  onFocus: (at: At) => void;
  onOpen: TaskListProps["onOpen"];
  onCheck: NonNullable<TaskListProps["onCheck"]>;
}

const occurrenceOf = (row: ListRow) => (row.kind === "goal" ? undefined : row.recurrenceId?.getTime());

const countOf = (row: ListRow) => (row.kind === "task" ? row.count : undefined);

const Row = memo(
  function Row({ row, index, time, which, tabbable, viewOnlyId, onFocus, onOpen, onCheck }: RowProps) {
    const name = row.title?.trim() ? row.title : "Untitled event";
    const done = row.kind === "done";
    const count = row.kind === "task" && row.count ? countText(row.count) : null;
    const focused = () => onFocus({ key: row.key, eventId: row.eventId, done, index });
    return (
      <li className={done ? "task-list-row-done" : undefined}>
        <label className="task-list-check">
          <input
            type="checkbox"
            aria-label={`Done: ${name}${which ? `, ${which}` : ""}`}
            checked={done}
            // Not disabled: it says why when it is tried.
            aria-disabled={!row.mayCheck}
            aria-describedby={row.mayCheck ? undefined : viewOnlyId}
            tabIndex={tabbable ? 0 : -1}
            onFocus={focused}
            onChange={(e) => {
              e.currentTarget.focus();
              onCheck(row, !done);
            }}
          />
        </label>
        <button
          type="button"
          tabIndex={tabbable ? 0 : -1}
          onFocus={focused}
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
          <span className="task-list-title">
            {name}
            {count && (
              <>
                <span aria-hidden="true" className="task-list-count">
                  {" "}
                  {count.short}
                </span>
                <span className="visually-hidden">, {count.words}</span>
              </>
            )}
          </span>
        </button>
      </li>
    );
  },
  // Rows are made anew whenever any event changes.
  (a, b) =>
    a.row.key === b.row.key &&
    a.row.title === b.row.title &&
    a.row.mayCheck === b.row.mayCheck &&
    a.index === b.index &&
    a.time === b.time &&
    a.which === b.which &&
    countOf(a.row) === countOf(b.row) &&
    a.tabbable === b.tabbable &&
    // The callbacks differ every time, but do the same for the same occurrence.
    occurrenceOf(a.row) === occurrenceOf(b.row)
);
