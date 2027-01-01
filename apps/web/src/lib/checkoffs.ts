import type { DecryptedEvent } from "./events.js";
import { hasStart } from "./eventContent.js";
import { occurrenceKey } from "./occurrenceKeys.js";
import type { List } from "./lists.js";
import { archivesFor, stateIn, type Archive, type CheckState, type StateFile } from "./stateFile.js";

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

export function isDone({ file, older }: Checkoffs, item: Item, start?: Date): boolean {
  if (item.recurrence && !start) return false;
  return isChecked({ file, older }, checkable(item, start));
}

export const isChecked = (checkoffs: Checkoffs, what: Checkable): boolean => stateOf(checkoffs, what) === "done";

/** Dismissed is for what should no longer be asked about, without being done.
 * Only for oneself. */
export const stateOf = ({ file, older }: Checkoffs, { eventId, occurrence }: Checkable): CheckState =>
  stateIn(file, itemKey(eventId), occurrence, undefined, older);

export type DoneLookup = (item: Item, start?: Date) => boolean;

export interface Lookups {
  isDone: DoneLookup;
  /** Done or dismissed. */
  isSettled: DoneLookup;
}

/** `isDone` for drawing: it remembers its answers, since the timeline asks for
 * all it shows on every frame. `need` hears of older files that would have to
 * be read for one. */
export function lookups(checkoffs: Checkoffs, need: (archives: Archive[]) => void): Lookups {
  const answers = new WeakMap<Item, Map<number, CheckState>>();
  const stateAt = (item: Item, start?: Date): CheckState => {
    if (item.recurrence && !start) return "none";
    let known = answers.get(item);
    if (!known) answers.set(item, (known = new Map()));
    const at = item.recurrence ? start!.getTime() : 0;
    let state = known.get(at);
    if (state === undefined) {
      const what = checkable(item, start);
      known.set(at, (state = stateOf(checkoffs, what)));
      const archives = checkoffs.file.archives.length > 0 ? archivesFor(checkoffs.file, what.occurrence) : [];
      if (archives.length > 0) need(archives);
    }
    return state;
  };
  return {
    isDone: (item, start) => stateAt(item, start) === "done",
    isSettled: (item, start) => stateAt(item, start) !== "none",
  };
}

/** The ids of the entries of a list that this person has ticked. */
export function tickedIn({ file, older }: Checkoffs, list: List): Set<string> {
  const isTicked = ({ id }: { id: string }) => stateIn(file, itemKey(list.id), id, undefined, older) === "done";
  return new Set(list.entries.filter(isTicked).map(({ id }) => id));
}
