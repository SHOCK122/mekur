import { flushSync } from "react-dom";
import { memo, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { VIEW_ONLY } from "../lib/checkoffs.js";
import { useSteadyOrder } from "../hooks/useSteadyOrder.js";
import { isSoon, nearSteps, nearText, type Near } from "../lib/deadline.js";
import type { TagDefinition } from "../lib/itemDetails.js";
import { countLevel, countText, doneKey, rowsIn, rowTimes, type Day, type DoneRow, type ListRow, type TaskRow } from "../lib/taskList.js";
import type { OpenRow } from "../lib/taskOrder.js";

export interface TaskListHandle {
  /** Focuses the row last used, or what is nearest to it now. */
  focus: () => void;
  /** Focuses the row with this key, if there is one, and unfolds what it is
   * in. */
  show: (key: string) => boolean;
}

interface TaskListProps {
  ref?: Ref<TaskListHandle>;
  day: Day;
  /** What is on in `day`, and goals that are due soon, in order. */
  tasks: OpenRow[];
  goals: OpenRow[];
  /** The person's tags, in the order they are shown in. */
  tags?: TagDefinition[];
  /** The ids of each item's tags. */
  tagsOf?: ReadonlyMap<string, string[]>;
  /** What was checked off. Shown on request. */
  done?: DoneRow[];
  /** Whether something that was on in `day` is among those. */
  doneToday?: boolean;
  /** Events from earlier days that may not have happened. Shown on request. */
  past?: TaskRow[];
  /** Whether something on today is hidden by its tags. */
  hiddenToday?: boolean;
  /** Checks a row off, or undoes that. Also called when the person may not,
   * to say why. */
  onCheck?: (row: ListRow, done: boolean) => void;
  /** The ids of items whose sub-items are shown. */
  unfolded?: ReadonlySet<string>;
  onFold?: (eventIds: string[], away: boolean) => void;
  /** Shows what is in these, without this being the person's choice. */
  onShowIn?: (eventIds: string[]) => void;
  /** Opens where the item is among others. */
  onArrange?: (row: ListRow) => void;
  /** For what is left from earlier days: another time, or no longer asked
   * about. */
  onReschedule?: (row: TaskRow) => void;
  onDismiss?: (row: TaskRow) => void;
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

const NONE: TagDefinition[] = [];
const NO_ROWS: TaskRow[] = [];
const NOTHING: ReadonlySet<string> = new Set();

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
  tasks: nextTasks,
  goals: nextGoals,
  tags = NONE,
  tagsOf,
  done = [],
  doneToday = false,
  past = NO_ROWS,
  hiddenToday = false,
  onOpen,
  onCheck = () => {},
  unfolded = NOTHING,
  onFold = () => {},
  onShowIn = () => {},
  onArrange,
  onReschedule,
  onDismiss,
  children,
}: TaskListProps) {
  const { tasks, goals, handlers } = useSteadyOrder(nextTasks, nextGoals);
  const headingId = useId();
  const helpId = useId();
  const goalsId = useId();
  const doneId = useId();
  const viewOnlyId = useId();
  const pastId = useId();
  const [doneOpen, setDoneOpen] = useState(false);
  const [pastOpen, setPastOpen] = useState(false);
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

  // In the order of the page: what is under a row comes right after it.
  const { rows, indexOf } = useMemo(() => {
    const seen = (row: ListRow): ListRow[] => [
      row,
      ...(unfolded.has(row.eventId) ? (row.children ?? []).flatMap(seen) : []),
    ];
    const rows = [...tasks, ...goals, ...(pastOpen ? past : []), ...(doneOpen ? done : [])].flatMap(seen);
    return { rows, indexOf: new Map(rows.map((row, index) => [row, index])) };
  }, [tasks, goals, past, pastOpen, done, doneOpen, unfolded]);
  const openCount = rows.length - (doneOpen ? done.length : 0);
  const isChecked = (at: At) =>
    at.done
      ? rowsIn([...tasks, ...goals, ...past]).some((row) => doneKey(row.key) === at.key)
      : done.some((row) => row.key === doneKey(at.key));
  const stop = current ? nearestRow(rows, current, isChecked(current)) : 0;

  function focusRow(index: number, options?: FocusOptions) {
    const row = sectionRef.current?.querySelectorAll("li")[index];
    const checkbox = onCheckboxRef.current ? row?.querySelector("input") : null;
    (checkbox ?? row?.querySelector("button") ?? sectionRef.current)?.focus(options);
  }
  useImperativeHandle(ref, () => ({
    focus: () => focusRow(stop),
    show: (key) => {
      const above = (list: ListRow[]): string[] | null => {
        for (const row of list) {
          const inside = row.key === key ? [] : above(row.children ?? []);
          if (inside) return row.key === key ? [] : [row.eventId, ...inside];
        }
        return null;
      };
      const path = above([...tasks, ...goals, ...past, ...(doneOpen ? done : [])]);
      if (!path) return false;
      if (!pastOpen && past.some((row) => row.key === key)) flushSync(() => setPastOpen(true));
      // At once, so that the row is there to go to.
      if (path.some((id) => !unfolded.has(id))) flushSync(() => onShowIn(path));
      onCheckboxRef.current = false;
      sectionRef.current?.querySelector<HTMLElement>(`li[data-row="${CSS.escape(key)}"] button`)?.focus();
      return true;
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
    for (const { eventId } of rowsIn([...tasks, ...past, ...done])) (seen.has(eventId) ? twice : seen).add(eventId);
    return twice;
  }, [tasks, past, done]);
  const timeText = (row: ListRow): string | null => {
    if (row.kind === "task") return row.carried ? dateOf(row.start) : timeOf(row);
    if (row.kind === "goal" || !row.start) return null;
    return row.start >= day.start && row.start < day.end ? startOf(row.start) : dateOf(row.start);
  };

  const draw = (row: ListRow, level = 1) => {
    const index = indexOf.get(row)!;
    const inside = row.children ?? [];
    const isFolded = !unfolded.has(row.eventId);
    return (
      <li key={row.key} data-row={row.key}>
        {drawRow(row, index, level)}
        {inside.length > 0 && !isFolded && (
          <ul role="list" aria-label={`Under ${nameOf(row)}`}>
            {inside.map((child) => draw(child, level + 1))}
          </ul>
        )}
      </li>
    );
  };

  const drawRow = (row: ListRow, index: number, level: number) => (
    <Row
      row={row}
      level={level}
      inside={rowsIn(row.children ?? []).length}
      folded={!unfolded.has(row.eventId)}
      onFold={onFold}
      onArrange={onArrange}
      index={row.kind === "done" ? index - openCount : index}
      time={timeText(row)}
      which={several.has(row.eventId) && row.kind !== "goal" && row.start ? startOf(row.start) : null}
      // What is done is no longer due.
      due={row.kind !== "done" ? dueOf(row) : null}
      within={unfolded.has(row.eventId) ? null : mostUrgentIn(row)}
      tags={tags.filter((tag) => tagsOf?.get(row.eventId)?.includes(tag.id)).map((tag) => tag.name)}
      tabbable={index === stop}
      onFocus={setCurrent}
      viewOnlyId={viewOnlyId}
      onOpen={onOpen}
      onCheck={onCheck}
      onReschedule={onReschedule}
      onDismiss={onDismiss}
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
          The most urgent come first. Use the up and down arrow keys to move through the list.
        </p>
      )}
      {tasks.length === 0 && (
        <p className="task-list-empty">
          {hiddenToday ? "What is on today is hidden." : doneToday ? "Nothing left today." : "Nothing on today."}
        </p>
      )}
      <span id={viewOnlyId} hidden>
        {VIEW_ONLY}
      </span>
      {rows.length + past.length + done.length > 0 && (
        <div className="task-list-rows" onKeyDown={handleKeyDown} {...handlers}>
          {/* The role is said again because Safari drops it from a list
              without bullets. */}
          {tasks.length > 0 && (
            <ul role="list" aria-labelledby={headingId}>
              {tasks.map((row) => draw(row))}
            </ul>
          )}
          {goals.length > 0 && (
            <>
              <h3 id={goalsId}>Goals</h3>
              <ul role="list" aria-labelledby={goalsId}>
                {goals.map((row) => draw(row))}
              </ul>
            </>
          )}
          {past.length > 0 && (
            <>
              <h3 className="task-list-done">
                <button
                  type="button"
                  aria-expanded={pastOpen}
                  aria-controls={pastOpen ? pastId : undefined}
                  onClick={() => setPastOpen(!pastOpen)}
                >
                  <span aria-hidden="true">{pastOpen ? "▾" : "▸"}</span> Did these happen? ({past.length})
                </button>
              </h3>
              {pastOpen && (
                <ul id={pastId} role="list" aria-label="Did these happen?">
                  {past.map((row) => draw(row))}
                </ul>
              )}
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
                  {done.map((row) => draw(row))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
      {children}
    </section>
  );
}

interface Due {
  text: string;
  near: Near;
}

const dueOf = ({ deadline, near = "later" }: ListRow): Due | null =>
  deadline === undefined ? null : { text: nearText(deadline, near), near };

/** What is due first of what is folded away in a row, if that is soon and
 * nearer than the row itself: it is why the row is where it is. */
function mostUrgentIn(row: ListRow): Due | null {
  const step = ({ near }: ListRow) => (near ? nearSteps.indexOf(near) : 0);
  const inside = rowsIn(row.children ?? []);
  const first = inside.reduce<ListRow>((most, other) => (step(other) > step(most) ? other : most), row);
  const due = dueOf(first);
  return first === row || !due || !isSoon(due.near) ? null : { ...due, text: `${nameOf(first)}: ${due.text}` };
}

/** When something is due. What is overdue has a symbol, and says so. */
function DueText({ due }: { due: Due }) {
  return (
    <span className={`task-list-due near-${due.near}`}>
      <span className="visually-hidden">, </span>
      {due.near === "overdue" && (
        <svg className="overdue-mark" viewBox="0 0 12 12" aria-hidden="true">
          <path fillRule="evenodd" d="M6 .5 11.8 11.2H.2ZM5.3 4.2V8h1.4V4.2ZM5.3 8.8v1.4h1.4V8.8Z" />
        </svg>
      )}
      {due.text}
    </span>
  );
}

const nameOf = (row: ListRow) => (row.title?.trim() ? row.title : "Untitled event");

interface RowProps {
  row: ListRow;
  /** 1 for one that is in no other. */
  level: number;
  /** How many rows are in it, at any level. */
  inside: number;
  folded: boolean;
  onFold: NonNullable<TaskListProps["onFold"]>;
  onArrange: TaskListProps["onArrange"];
  index: number;
  /** Null for what has none. */
  time: string | null;
  /** Which one it is, when there are several. */
  which: string | null;
  /** By when, for what has a deadline. */
  due: Due | null;
  /** The same of something in it that is folded away. */
  within: Due | null;
  /** The names of its tags. */
  tags: string[];
  tabbable: boolean;
  viewOnlyId: string;
  onFocus: (at: At) => void;
  onOpen: TaskListProps["onOpen"];
  onCheck: NonNullable<TaskListProps["onCheck"]>;
  onReschedule: TaskListProps["onReschedule"];
  onDismiss: TaskListProps["onDismiss"];
}

const occurrenceOf = (row: ListRow) => (row.kind === "goal" ? undefined : row.recurrenceId?.getTime());

const countOf = (row: ListRow) => (row.kind === "task" ? row.count : undefined);

const Row = memo(
  function Row({ row, level, inside, folded, onFold, onArrange, index, time, which, due, within, tags, tabbable, viewOnlyId, onFocus, onOpen, onCheck, onReschedule, onDismiss }: RowProps) {
    const name = nameOf(row);
    const done = row.kind === "done";
    const count = row.kind === "task" && row.count ? countText(row.count) : null;
    const carried = row.kind === "task" && row.carried ? row : null;
    const action = (text: string, act: (row: TaskRow) => void) => (
      <button
        type="button"
        tabIndex={tabbable ? 0 : -1}
        aria-label={`${text} ${name}${which ? `, ${which}` : ""}`}
        onFocus={focused}
        onClick={(e) => {
          e.currentTarget.focus();
          act(carried!);
        }}
      >
        {text}
      </button>
    );
    const focused = () => onFocus({ key: row.key, eventId: row.eventId, done, index });
    return (
      <div className={`task-list-row${done ? " task-list-row-done" : ""}${due ? ` row-${due.near}` : ""}`}>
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
            {row.next && (
              <>
                <span className="next-mark">Next</span>
                <span className="visually-hidden">:</span>{" "}
              </>
            )}
            {row.important && (
              <>
                <span className="visually-hidden">Important: </span>
                <span aria-hidden="true" className="important-star">
                  &#9733;
                </span>
              </>
            )}
            {name}
            {count && (
              <>
                {" "}
                <span aria-hidden="true" className={`task-list-count missed-${countLevel(countOf(row))}`}>
                  {count.short}
                </span>
                <span className="visually-hidden">, {count.words}</span>
              </>
            )}
          </span>
          {row.under && (
            <span className={row.under.direct ? "visually-hidden" : "task-list-due"}>
              <span className="visually-hidden">, {level > 1 && `level ${level}, `}</span>
              under {row.under.title.trim() || "Untitled event"}
            </span>
          )}
          {due && <DueText due={due} />}
          {within && <DueText due={within} />}
          {tags.length > 0 && (
            <span className="task-list-tags">
              <span className="visually-hidden">, {tags.length === 1 ? "tag" : "tags"}: </span>
              {tags.map((tag, i) => (
                <span key={i} className="tag">
                  {tag}
                  {i < tags.length - 1 && <span className="visually-hidden">, </span>}
                </span>
              ))}
            </span>
          )}
        </button>
        {inside > 0 && (
          <button
            type="button"
            className="task-list-side"
            tabIndex={tabbable ? 0 : -1}
            aria-expanded={!folded}
            aria-label={`${inside} under ${name}`}
            onFocus={focused}
            onClick={(e) => {
              e.currentTarget.focus();
              onFold([row.eventId], !folded);
            }}
          >
            {inside} <span aria-hidden="true">{folded ? "▸" : "▾"}</span>
          </button>
        )}
        {onArrange && !done && (
          <button
            type="button"
            className="task-list-side"
            tabIndex={tabbable ? 0 : -1}
            aria-label={`Arrange ${name}`}
            title="Arrange"
            onFocus={focused}
            onClick={(e) => {
              e.currentTarget.focus();
              onArrange(row);
            }}
          >
            <span aria-hidden="true" className="task-list-dots">
              ⋯
            </span>
          </button>
        )}
        {carried && (onReschedule || onDismiss) && (
          <div className="task-list-actions">
            {onReschedule && row.mayCheck && action("Reschedule", onReschedule)}
            {onDismiss && action("Dismiss", onDismiss)}
          </div>
        )}
      </div>
    );
  },
  // Rows are made anew whenever any event changes.
  (a, b) =>
    a.row.key === b.row.key &&
    a.row.title === b.row.title &&
    a.row.mayCheck === b.row.mayCheck &&
    a.index === b.index &&
    a.level === b.level &&
    a.inside === b.inside &&
    a.folded === b.folded &&
    a.row.under?.title === b.row.under?.title &&
    a.row.under?.direct === b.row.under?.direct &&
    (a.row.kind === "task" && a.row.carried) === (b.row.kind === "task" && b.row.carried) &&
    a.time === b.time &&
    a.which === b.which &&
    countOf(a.row) === countOf(b.row) &&
    a.due?.text === b.due?.text &&
    a.due?.near === b.due?.near &&
    a.within?.text === b.within?.text &&
    a.row.important === b.row.important &&
    a.row.next === b.row.next &&
    a.tags.join("\n") === b.tags.join("\n") &&
    a.tabbable === b.tabbable &&
    // The callbacks differ every time, but do the same for the same occurrence.
    occurrenceOf(a.row) === occurrenceOf(b.row)
);
