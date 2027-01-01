import { dueOrder, isSoon, nearSteps } from "./deadline.js";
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
  /** What is on today, and the goals that are due by tomorrow. */
  tasks: OpenRow[];
  goals: OpenRow[];
}

/** How near the deadline is of a row, or of anything in it, whichever is
 * nearer. What this person can't check off doesn't stay at the top once it
 * is overdue: they couldn't clear it. */
function dueStep(row: ListRow): number {
  return Math.max(
    ...[row, ...rowsIn(row.children ?? [])].map(({ near, mayCheck }) =>
      near === undefined || (near === "overdue" && !mayCheck) ? 0 : nearSteps.indexOf(near)
    )
  );
}

/** Where a row comes, by what counts most first. Lower is earlier. */
function placeOf(row: OpenRow): number[] {
  const due = row.deadline !== undefined && row.near !== undefined ? dueOrder(row.deadline) : Infinity;
  return [
    -dueStep(row),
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

/** The list in order. Goals that are due soon are with today's. What is
 * under an item stays in its own order. */
export function arranged({ tasks, goals }: { tasks: readonly OpenRow[]; goals: readonly OpenRow[] }): Arranged {
  const rises = (row: OpenRow) => isSoon(nearSteps[dueStep(row)]);
  return {
    tasks: byUrgency([...tasks, ...goals.filter(rises)]),
    goals: byUrgency(goals.filter((row) => !rises(row))),
  };
}

/** `next` with its rows in the order of `before`, for while someone is using
 * the list. What is new goes after the row that it belongs after. */
export function inOrderOf(before: Arranged, next: Arranged): Arranged {
  const rows = new Map([...next.tasks, ...next.goals].map((row) => [row.key, row]));
  const wasGoal = new Set(before.goals.map((row) => row.key));
  const wasTask = new Set(before.tasks.map((row) => row.key));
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
