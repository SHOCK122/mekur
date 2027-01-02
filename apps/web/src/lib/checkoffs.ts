import type { DecryptedEvent } from "./events.js";
import { hasStart } from "./eventContent.js";
import { occurrenceKey } from "./occurrenceKeys.js";
import type { List } from "./lists.js";
import { ITEM } from "./groupFile.js";
import type { SharedStates } from "./groupFileSync.js";
import { archivesFor, stateIn, type Archive, type StateFile } from "./stateFile.js";

/**
 * What is done. Everything that shows or changes this asks here, and never
 * reads the check-off files itself (docs/plans/checkoffs.md).
 */

/** This account's check-offs, as last read. */
export interface Checkoffs {
  file: StateFile;
  /** What moved out of the file when it was full, newest first. Only what
   * was asked for. */
  older: readonly StateFile[];
  /** Items that are shared. What is known of these isn't in the others. */
  shared: SharedStates;
}

type Item = Pick<DecryptedEvent, "id" | "canEdit" | "startTime" | "recurrence" | "history">;

/** One thing that can be checked off: an item, or one occurrence of it. */
export interface Checkable {
  eventId: string;
  /** Which occurrence, by the name it keeps when the series is moved. */
  occurrence: string;
}

/** `start` is the one the series gives the occurrence, wherever it was moved
 * to. It isn't needed for what doesn't repeat. */
export function checkable(item: Item, start?: Date): Checkable {
  return { eventId: item.id, occurrence: item.recurrence && start && hasStart(item) ? occurrenceKey(item, start) : "" };
}

/** The name of an item in the files. The server writes ids in lower case. */
export const itemKey = (eventId: string) => eventId.toLowerCase();

/** Whether this person can check it off. Null for a series as a whole: only
 * its occurrences can be. */
export function mayCheckOff(item: Item, start?: Date): boolean | null {
  return item.recurrence && !start ? null : item.canEdit;
}

/** For someone who can only view it. */
export const VIEW_ONLY = "Only people who can edit this can check it off.";

export function isDone(checkoffs: Checkoffs, item: Item, start?: Date): boolean {
  if (item.recurrence && !start) return false;
  return isChecked(checkoffs, checkable(item, start));
}

export function isChecked({ file, older, shared }: Checkoffs, { eventId, occurrence }: Checkable): boolean {
  const group = shared.get(itemKey(eventId));
  if (group) return stateIn(group.file, ITEM, occurrence, group.person) === "done";
  return stateIn(file, itemKey(eventId), occurrence, undefined, older) === "done";
}

export type DoneLookup = (item: Item, start?: Date) => boolean;

/** `isDone` for drawing: it remembers its answers, since the timeline asks for
 * all it shows on every frame. `need` hears of older files that would have to
 * be read for one. */
export function doneLookup(checkoffs: Checkoffs, need: (archives: Archive[]) => void): DoneLookup {
  const answers = new WeakMap<Item, Map<number, boolean>>();
  return (item, start) => {
    if (item.recurrence && !start) return false;
    let known = answers.get(item);
    if (!known) answers.set(item, (known = new Map()));
    const at = item.recurrence ? start!.getTime() : 0;
    let done = known.get(at);
    if (done === undefined) {
      const what = checkable(item, start);
      known.set(at, (done = isChecked(checkoffs, what)));
      const archives = checkoffs.file.archives.length > 0 ? archivesFor(checkoffs.file, what.occurrence) : [];
      if (archives.length > 0) need(archives);
    }
    return done;
  };
}

/** The ids of the entries of a list that this person has ticked. */
export function tickedIn(checkoffs: Checkoffs, list: List): Set<string> {
  const isTicked = ({ id }: { id: string }) => isChecked(checkoffs, { eventId: list.id, occurrence: id });
  return new Set(list.entries.filter(isTicked).map(({ id }) => id));
}
