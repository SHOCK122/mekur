import { dueOrder, nearSteps, type Near } from "./deadline.js";
import { countLevel, rowsIn, type GoalRow, type ListRow, type TaskRow } from "./taskList.js";

/**
 * In what order the list is: the most urgent first.
 *
 * Steps that are compared one after the other, rather than points that are
 * added up. So it can be said in a sentence why one row is above another,
 * and nothing moves because of a small change somewhere.
 */

export type OpenRow = TaskRow | GoalRow;

export interface Arranged {
  /** What is on today, and the goals that are due by tomorrow or come next. */
  tasks: OpenRow[];
  goals: OpenRow[];
}

/** What puts a row higher, from least to most. What comes next goes after
 * what is due today. */
const steps: (Near | "next")[] = [...nearSteps];
steps.splice(steps.indexOf("today"), 0, "next");

/** How near the deadline is of a row, or of anything in it, whichever is
 * nearer. What this person can't check off doesn't stay at the top once it
 * is overdue: they couldn't clear it. */
function stepOf(row: ListRow): number {
  return Math.max(
    row.next ? steps.indexOf("next") : 0,
    ...[row, ...rowsIn(row.children ?? [])].map(({ near, mayCheck }) =>
      near === undefined || (near === "overdue" && !mayCheck) ? 0 : steps.indexOf(near)
    )
  );
}

/** Where a row comes, by what counts most first. Lower is earlier. */
function placeOf(row: OpenRow): number[] {
  const due = row.deadline !== undefined && row.near !== undefined ? dueOrder(row.deadline) : Infinity;
  return [
    -stepOf(row),
    row.important ? 0 : 1,
    row.kind === "task" ? -countLevel(row.count) : 0,
    // What became overdue last comes first: old ones don't bury it.
    row.near === "overdue" ? -due : row.kind === "task" ? row.start.getTime() : due,
  ];
}

export function byUrgency(rows: readonly OpenRow[]): OpenRow[] {
  const places = new Map(rows.map((row) => [row, placeOf(row)]));
  // Rows that are equal stay as they were: in order of time, or of age.
  return [...rows].sort((a, b) => {
    const [x, y] = [places.get(a)!, places.get(b)!];
    const i = x.findIndex((value, at) => value !== y[at]);
    return i < 0 ? 0 : x[i]! < y[i]! ? -1 : 1;
  });
}

/** The list in order. Goals that are due soon, or come next, are with today's. What is
 * under an item stays in its own order. */
export function arranged({ tasks, goals }: { tasks: readonly OpenRow[]; goals: readonly OpenRow[] }): Arranged {
  const rises = (row: OpenRow) => stepOf(row) >= steps.indexOf("tomorrow");
  return {
    tasks: byUrgency([...tasks, ...goals.filter(rises)]),
    goals: byUrgency(goals.filter((row) => !rises(row))),
  };
}

/** `next` with its rows in the order of `before`, for while someone is using
 * the list. What is new goes after the row that it belongs after. So does what
 * comes next from now on: it takes the place of the one before it, which was
 * just checked off, and nothing else moves. */
export function inOrderOf(before: Arranged, next: Arranged): Arranged {
  const rows = new Map([...next.tasks, ...next.goals].map((row) => [row.key, row]));
  const wasNext = new Set([...before.tasks, ...before.goals].filter((row) => row.next).map((row) => row.key));
  const kept = (old: OpenRow[]) => new Set(old.map(({ key }) => key).filter((key) => !rows.get(key)?.next || wasNext.has(key)));
  const wasGoal = kept(before.goals);
  const wasTask = kept(before.tasks);
  // Something with a time is never a goal.
  const staysGoal = (row: OpenRow) => wasGoal.has(row.key) && row.kind === "goal";
  const part = (old: OpenRow[], now: OpenRow[], belongs: (row: OpenRow) => boolean, other: (row: OpenRow) => boolean) => {
    const result = old.flatMap(({ key }) => {
      const row = rows.get(key);
      return row && belongs(row) ? [row] : [];
    });
    const placed = new Set(result);
    let after = -1;
    for (const row of now) {
      if (placed.has(row)) after = result.indexOf(row);
      else if (!other(row)) result.splice(++after, 0, row);
    }
    return result;
  };
  const staysTask = (row: OpenRow) => wasTask.has(row.key);
  return {
    tasks: part(before.tasks, next.tasks, staysTask, staysGoal),
    goals: part(before.goals, next.goals, staysGoal, staysTask),
  };
}
