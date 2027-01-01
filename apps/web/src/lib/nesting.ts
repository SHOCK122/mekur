import type { DecryptedEvent } from "./events.js";
import type { DoneRow, GoalRow, ListRow, TaskRow } from "./taskList.js";

/**
 * Items under other items. Each item says which one it is under and where
 * among the others there (itemDetails.ts). This is the one place that makes
 * a tree of that.
 *
 * What is stored can be wrong: the item above may be gone, and another
 * program may have put two items under each other. Reading it never fails,
 * and every item is somewhere.
 */

/** An item on its own is at level 1. Enough for a morning with steps in
 * steps, and names still have room on a phone. */
export const MAX_LEVELS = 5;

export interface Placed {
  id: string;
  /** The item it is under. */
  parent?: string;
  /** Where it is among those, lowest first. */
  place?: number;
}

export interface Tree {
  /** The item that each one is under, for those that are under one. */
  parents: ReadonlyMap<string, string>;
  /** What is under each item, in order. */
  children: ReadonlyMap<string, string[]>;
}

export function treeOf(items: readonly Placed[]): Tree {
  const byId = new Map(items.map((item) => [item.id, item]));
  const parents = new Map<string, string>();
  // In a fixed order, so that a circle is opened at the same item everywhere.
  for (const { id, parent } of [...items].sort((a, b) => (a.id < b.id ? 1 : -1))) {
    if (parent === undefined || !byId.has(parent)) continue;
    let above: string | undefined = parent;
    while (above !== undefined && above !== id) above = parents.get(above);
    if (above === undefined) parents.set(id, parent);
  }
  const children = new Map<string, string[]>();
  const placeOf = (id: string) => byId.get(id)!.place ?? Infinity;
  for (const [id, parent] of parents) children.set(parent, [...(children.get(parent) ?? []), id]);
  for (const ids of children.values()) {
    ids.sort((a, b) => (placeOf(a) === placeOf(b) ? (a < b ? -1 : 1) : placeOf(a) - placeOf(b)));
  }
  return { parents, children };
}

export const placedOf = (events: readonly DecryptedEvent[]): Placed[] =>
  events.map(({ id, privateDetails }) => ({ id, parent: privateDetails?.parent, place: privateDetails?.place }));

function levelOf(tree: Tree, id: string): number {
  const above = tree.parents.get(id);
  return above === undefined ? 1 : 1 + levelOf(tree, above);
}

/** How many levels an item and what is under it take. */
function heightOf(tree: Tree, id: string): number {
  return 1 + Math.max(0, ...(tree.children.get(id) ?? []).map((child) => heightOf(tree, child)));
}

/** Everything under an item, at any level. */
export function allUnder(tree: Tree, id: string): string[] {
  return (tree.children.get(id) ?? []).flatMap((child) => [child, ...allUnder(tree, child)]);
}

/** Whether there is a level left under an item. */
export const hasRoomUnder = (tree: Tree, id: string): boolean => levelOf(tree, id) < MAX_LEVELS;

/** Why an item can't be put under another, or null. */
export function nestingProblem(tree: Tree, id: string, parent: string): string | null {
  if (id === parent || allUnder(tree, id).includes(parent)) return "An item can’t be under itself.";
  if (levelOf(tree, parent) + heightOf(tree, id) > MAX_LEVELS) {
    return `Items can be at most ${MAX_LEVELS} levels deep.`;
  }
  return null;
}

export interface UnderShared {
  /** What goes along, each after the one it is under. */
  items: { id: string; parent: string; title: string; level: number }[];
  /** The titles of what doesn't, because this person can only view it. */
  left: string[];
}

/** What is under an item and can be shared with it. What is under something
 * that stays behind goes under the next one up, so that the other person
 * can't tell that anything is missing. */
export function underShared(events: readonly DecryptedEvent[], id: string): UnderShared {
  const tree = treeOf(placedOf(events));
  const byId = new Map(events.map((event) => [event.id, event]));
  const result: UnderShared = { items: [], left: [] };
  const add = (from: string, parent: string, level: number) => {
    for (const child of tree.children.get(from) ?? []) {
      const { title, canEdit } = byId.get(child)!;
      if (canEdit) result.items.push({ id: child, parent, title, level });
      else result.left.push(title);
      add(child, canEdit ? child : parent, canEdit ? level + 1 : level);
    }
  };
  add(id, id, 1);
  return result;
}

export type NestingChange =
  | { kind: "under"; id: string; parent: string }
  /** One level up. */
  | { kind: "out"; id: string }
  /** Among those under the same item: -1 is one earlier. */
  | { kind: "by"; id: string; by: -1 | 1 }
  /** The item goes, and what is under it takes its place. */
  | { kind: "gone"; id: string };

/** Where items are after `change`: those that it may have moved. Throws if
 * it isn't possible with what is stored by now. */
export function nestingAfter(items: readonly Placed[], change: NestingChange): Placed[] {
  const tree = treeOf(items);
  const { id } = change;
  const parent = tree.parents.get(id);
  const under = (above: string | undefined, ids: string[]): Placed[] =>
    // On their own, items are in order of time or age.
    ids.map((child, place) => (above === undefined ? { id: child } : { id: child, parent: above, place }));
  const siblings = parent === undefined ? [] : tree.children.get(parent)!;

  switch (change.kind) {
    case "under": {
      if (!items.some((item) => item.id === change.parent)) throw new Error("That item is no longer on your schedule.");
      if (change.parent === parent) return [];
      const problem = nestingProblem(tree, id, change.parent);
      if (problem) throw new Error(problem);
      return under(change.parent, [...(tree.children.get(change.parent) ?? []), id]);
    }
    case "out": {
      if (parent === undefined) return [];
      const above = tree.parents.get(parent);
      if (above === undefined) return under(undefined, [id]);
      return under(
        above,
        tree.children.get(above)!.flatMap((other) => (other === parent ? [other, id] : [other]))
      );
    }
    case "by": {
      const from = siblings.indexOf(id);
      const to = from + change.by;
      if (from < 0 || to < 0 || to >= siblings.length) return [];
      const next = [...siblings];
      next.splice(from, 1);
      next.splice(to, 0, id);
      return under(parent, next);
    }
    case "gone": {
      const freed = tree.children.get(id) ?? [];
      if (freed.length === 0) return [];
      return parent === undefined
        ? under(undefined, freed)
        : under(parent, siblings.flatMap((other) => (other === id ? freed : [other])));
    }
  }
}

/**
 * Marks what comes next. Once something is done, that is the first under it
 * that isn't, and then the one after that. What is under one that was done
 * comes before the one after it.
 *
 * For what repeats, this goes by the day: `done` has only today's. Passed
 * over is what would keep the others waiting: what has no occurrence today,
 * what repeats under something that is done for good, and what this person
 * can't check off.
 */
export function withNext(
  { tasks, goals, done }: { tasks: readonly TaskRow[]; goals: readonly GoalRow[]; done: readonly DoneRow[] },
  events: readonly DecryptedEvent[]
): { tasks: TaskRow[]; goals: GoalRow[] } {
  const tree = treeOf(placedOf(events));
  const repeating = new Set(events.filter((event) => event.recurrence).map((event) => event.id));
  // Of one that is on more than once, the first.
  const open = new Map([...tasks, ...goals].reverse().map((row) => [row.eventId, row]));
  const finished = new Set(done.map((row) => row.eventId).filter((id) => !open.has(id)));

  const passedOver = (row: TaskRow | GoalRow, parent: string) =>
    !row.mayCheck || (repeating.has(row.eventId) && (!repeating.has(parent) || (row.kind === "task" && Boolean(row.carried))));
  const firstLeft = (parent: string): TaskRow | GoalRow | undefined => {
    for (const child of tree.children.get(parent) ?? []) {
      const row = open.get(child);
      const found = row ? (passedOver(row, parent) ? undefined : row) : finished.has(child) ? firstLeft(child) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  const next = new Set([...finished].map(firstLeft));
  const mark = <T extends TaskRow | GoalRow>(row: T): T => (next.has(row) ? { ...row, next: true } : row);
  return { tasks: tasks.map(mark), goals: goals.map(mark) };
}

/** What comes next now that `id` is done: under it, or else after it. */
export function nextAfter(rows: readonly ListRow[], id: string, events: readonly DecryptedEvent[]): ListRow | undefined {
  const tree = treeOf(placedOf(events));
  const parent = tree.parents.get(id);
  for (const above of parent === undefined ? [id] : [id, parent]) {
    const under = new Set(allUnder(tree, above));
    const found = rows.find((row) => row.next && under.has(row.eventId));
    if (found) return found;
  }
  return undefined;
}

/**
 * The rows of the list, with those of items that are under another inside
 * its row. `tasks` stays what is on today: something with a time isn't put
 * inside a goal, where it would be missed. If the item above has no row, the
 * next one up is used. If none has, the row is on its own. Either way it says
 * what it is under.
 */
export function nestRows(
  tasks: readonly TaskRow[],
  goals: readonly GoalRow[],
  events: readonly DecryptedEvent[]
): { tasks: TaskRow[]; goals: GoalRow[] } {
  const tree = treeOf(placedOf(events));
  if (tree.parents.size === 0) return { tasks: [...tasks], goals: [...goals] };
  const titles = new Map(events.map((event) => [event.id, event.title]));
  const order = new Map(
    events
      .filter((event) => !tree.parents.has(event.id))
      .flatMap((event) => [event.id, ...allUnder(tree, event.id)])
      .map((id, index) => [id, index])
  );

  const rows = [...tasks, ...goals].map((row) => ({ ...row, children: [] as (TaskRow | GoalRow)[] }));
  // Of one that is on more than once, what is under it is with the first.
  const taskOf = new Map([...rows].reverse().flatMap((row) => (row.kind === "task" ? [[row.eventId, row]] : [])));
  const goalOf = new Map(rows.flatMap((row) => (row.kind === "goal" ? [[row.eventId, row]] : [])));
  const roots: typeof rows = [];
  for (const row of rows) {
    const parent = tree.parents.get(row.eventId);
    let above = parent;
    const hostOf = (id: string) => taskOf.get(id) ?? (row.kind === "goal" ? goalOf.get(id) : undefined);
    while (above !== undefined && !hostOf(above)) above = tree.parents.get(above);
    if (parent !== undefined) row.under = { title: titles.get(parent) ?? "", direct: above === parent };
    if (above === undefined) roots.push(row);
    else hostOf(above)!.children.push(row);
  }
  // Stable, so that one that is on more than once stays in order of time.
  for (const row of rows) row.children.sort((a, b) => order.get(a.eventId)! - order.get(b.eventId)!);
  return {
    tasks: roots.filter((row) => row.kind === "task") as TaskRow[],
    goals: roots.filter((row) => row.kind === "goal") as GoalRow[],
  };
}
