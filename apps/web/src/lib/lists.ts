import type { ListEntry } from "@schedule-app/shared";
import type { DecryptedEvent } from "./events.js";

/**
 * Plain lists. A list is one item that holds all its entries, in order.
 * What is ticked isn't in it: those are check-offs (checkoffs.ts).
 *
 * Each thing someone does is a change of its own, applied to the list as it
 * is stored by then. So two devices that change different entries both keep
 * what they did. Applying a change twice is the same as once, so one that
 * may or may not have been saved can be sent again.
 */

export const MAX_LIST_NAME = 100;
export const MAX_ENTRIES = 500;
export const MAX_ENTRY_TEXT = 200;
/** Most bytes of all entries together. An item holds just under 96 KB, and
 * its name and shared tags need some of that. */
export const MAX_ENTRIES_BYTES = 80 * 1024;

export type List = DecryptedEvent & { entries: ListEntry[] };

/** Whatever else it has: a list isn't on the timeline or among the goals. */
export function isList(item: DecryptedEvent): item is List {
  return item.entries !== undefined;
}

export type EntryChange =
  | { kind: "add"; id: string; text: string }
  /** `from` is the text it had when the person began. */
  | { kind: "edit"; id: string; from: string; to: string }
  /** To just before or after another. */
  | { kind: "move"; id: string; to: "before" | "after"; other: string }
  /** As the person saw them. One that has another text by now stays. */
  | { kind: "remove"; entries: ListEntry[] }
  /** Undoes a removal: each goes after the one it was after. */
  | { kind: "restore"; entries: { entry: ListEntry; after: string | null }[] };

/** Its text as it is stored: in one line, without spaces around it. */
export const tidyText = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();

/** Why this can't be the text of an entry, or null. */
export function textProblem(text: string): string | null {
  const tidy = tidyText(text);
  if (!tidy) return "Type something first.";
  if (tidy.length > MAX_ENTRY_TEXT) {
    return `An entry can have at most ${MAX_ENTRY_TEXT} characters. This has ${tidy.length}.`;
  }
  return null;
}

export function listNameProblem(name: string): string | null {
  const tidy = tidyText(name);
  if (!tidy) return "Give the list a name.";
  if (tidy.length > MAX_LIST_NAME) return `A list’s name can have at most ${MAX_LIST_NAME} characters.`;
  return null;
}

export function newEntryId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
}

const bytesOf = (entries: readonly ListEntry[]) => new TextEncoder().encode(JSON.stringify(entries)).length;

/** Why there is no room for this in the list, or null. */
function roomProblem(entries: readonly ListEntry[]): string | null {
  if (entries.length > MAX_ENTRIES) return `A list can have at most ${MAX_ENTRIES} entries. Remove some first.`;
  if (bytesOf(entries) > MAX_ENTRIES_BYTES) return "This list is full. Remove or shorten some entries first.";
  return null;
}

/** Why this change can't be made to the list, or null. */
export function changeProblem(entries: ListEntry[], change: EntryChange): string | null {
  return entriesAfter(entries, [change]).problems[0] ?? null;
}

/** The entries after `changes`, and why some of those couldn't be made. */
export function entriesAfter(
  entries: ListEntry[],
  changes: readonly EntryChange[]
): { entries: ListEntry[]; problems: string[] } {
  const problems: string[] = [];
  let now = entries;
  for (const change of changes) {
    const next = after(now, change);
    if (typeof next === "string") problems.push(next);
    else now = next;
  }
  return { entries: now, problems };
}

/** The entries after one change, or why not. */
function after(entries: ListEntry[], change: EntryChange): ListEntry[] | string {
  /** Only what makes it larger can be refused for that. */
  const larger = (next: ListEntry[]) => roomProblem(next) ?? next;
  switch (change.kind) {
    case "add": {
      if (entries.some((entry) => entry.id === change.id)) return entries;
      return larger([...entries, { id: change.id, text: change.text }]);
    }
    case "edit": {
      const { id, from, to } = change;
      const entry = entries.find((e) => e.id === id);
      if (!entry) return `“${from}” was removed on another device, so your change to it wasn’t saved.`;
      if (entry.text === to) return entries;
      if (entry.text !== from) {
        return `“${from}” was changed to “${entry.text}” on another device, so your change to it wasn’t saved.`;
      }
      const next = entries.map((e) => (e === entry ? { ...e, text: to } : e));
      return to.length > from.length ? larger(next) : next;
    }
    case "move": {
      const entry = entries.find((e) => e.id === change.id);
      if (!entry || change.id === change.other || !entries.some((e) => e.id === change.other)) return entries;
      return entries
        .filter((e) => e !== entry)
        .flatMap((e) => (e.id !== change.other ? [e] : change.to === "before" ? [entry, e] : [e, entry]));
    }
    case "remove": {
      const seen = new Map(change.entries.map((entry) => [entry.id, entry.text]));
      const changed = entries.find((e) => seen.has(e.id) && seen.get(e.id) !== e.text);
      const next = entries.filter((e) => seen.get(e.id) !== e.text);
      if (changed && next.length === entries.length) {
        return `“${seen.get(changed.id)}” was changed to “${changed.text}” on another device, so it wasn’t removed.`;
      }
      return next;
    }
    case "restore": {
      const next = [...entries];
      for (const { entry, after: before } of change.entries) {
        if (next.some((e) => e.id === entry.id)) continue;
        const index = before === null ? -1 : next.findIndex((e) => e.id === before);
        // If that one is gone too, at the end.
        next.splice(before !== null && index < 0 ? next.length : index + 1, 0, entry);
      }
      return larger(next);
    }
  }
}

/** The texts that these changes would have put in a list, as last typed. */
export function typedIn(changes: readonly EntryChange[]): string[] {
  const texts = new Map<string, string>();
  for (const change of changes) {
    if (change.kind === "add") texts.set(change.id, change.text);
    else if (change.kind === "edit") texts.set(change.id, change.to);
    else if (change.kind === "remove") for (const { id } of change.entries) texts.delete(id);
    else if (change.kind === "restore") for (const { entry } of change.entries) texts.set(entry.id, entry.text);
  }
  return [...texts.values()];
}

/** What undoes the removal of these. */
export function restoring(entries: readonly ListEntry[], removed: readonly ListEntry[]): EntryChange {
  return {
    kind: "restore",
    entries: removed.map((entry) => ({ entry, after: entries[entries.indexOf(entry) - 1]?.id ?? null })),
  };
}
