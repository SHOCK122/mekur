import type { DecryptedEvent } from "./events.js";
import type { List } from "./lists.js";
import { stateIn, type StateFile } from "./stateFile.js";

/**
 * What is done. Everything that shows or changes this asks here, and never
 * reads the check-off files itself (docs/plans/checkoffs.md).
 */

/** This account's check-offs, as last read. */
export interface Checkoffs {
  file: StateFile;
  /** What moved out of the file when it was full. Empty until it is read. */
  older: readonly StateFile[];
}

type Item = Pick<DecryptedEvent, "id" | "canEdit" | "recurrence">;

/** The name of an item in the files. The server writes ids in lower case. */
export const itemKey = (eventId: string) => eventId.toLowerCase();

/** Whether this person can check it off. Null for what can't be done as a
 * whole: of something that repeats, each occurrence is (#134). */
export function mayCheckOff(item: Item): boolean | null {
  return item.recurrence ? null : item.canEdit;
}

/** For someone who can only view it. */
export const VIEW_ONLY = "Only people who can edit this can check it off.";

/** The ids of the entries of a list that this person has ticked. */
export function tickedIn({ file, older }: Checkoffs, list: List): Set<string> {
  const isTicked = ({ id }: { id: string }) => stateIn(file, itemKey(list.id), id, undefined, older) === "done";
  return new Set(list.entries.filter(isTicked).map(({ id }) => id));
}

export function isDone({ file, older }: Checkoffs, item: Item): boolean {
  return !item.recurrence && stateIn(file, itemKey(item.id), undefined, undefined, older) === "done";
}
