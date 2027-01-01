import { decryptPart, deriveFrom, encryptPart, fromBase64 } from "@schedule-app/crypto";
import { emptyFile, NewerFileError, readFile, writeFile, type StateFile } from "./stateFile.js";

/**
 * A file that people who share items have in common (docs/plans/checkoffs.md,
 * "Group files"). It has a section for each item, encrypted with a key that
 * only comes from the item's own key. Whoever can't open a section carries it
 * along as it is.
 *
 * This is only the format. Nothing here reads or saves.
 */

/** Where a file is, and how to open it. In the encrypted content of each item
 * that is in it. */
export interface GroupPointer {
  eventId: string;
  viewToken: string;
  editToken: string;
  eventKey: string;
}

export interface GroupFile {
  raw: Record<string, unknown>;
  revision: number;
  /** By tag. */
  sections: Map<string, string>;
}

/** What an item's section says. */
export type Section =
  | { kind: "none" }
  /** It is there, but can't be read: it was damaged. */
  | { kind: "damaged" }
  /** The item is in another file now. `state` is what was here last, for
   * whoever finishes an interrupted move. */
  | { kind: "moved"; to: GroupPointer; state: StateFile }
  | { kind: "here"; state: StateFile };

const FORMAT = 1;
/** A section takes a multiple of this. */
export const CELL_BYTES = 512;
/** Once a file is this big, newly shared items start another one. */
export const FULL_BYTES = 64 * 1024;
const TAG_BYTES = 9;
/** What an item is called in its own section, where its id says nothing. */
export const ITEM = "i";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function readPointer(raw: unknown): GroupPointer | null {
  if (!isObject(raw)) return null;
  const { eventId, viewToken, editToken, eventKey } = raw;
  return [eventId, viewToken, editToken, eventKey].every(isText) ? (raw as unknown as GroupPointer) : null;
}

/** An item's name in the file `fileId`, and the key of its section there. In
 * another file both are different. */
export function sectionKeys(fileId: string, itemKey: string): { tag: string; key: string } {
  return {
    tag: deriveFrom(itemKey, fileId, "section-tag", TAG_BYTES),
    key: deriveFrom(itemKey, fileId, "section-key"),
  };
}

export const emptyGroup = (): GroupFile => ({ raw: {}, revision: 0, sections: new Map() });

/** The file as it was decrypted. What isn't a section is left out. */
export function readGroup(contents: unknown): GroupFile {
  const group = emptyGroup();
  if (!isObject(contents)) return group;
  if (typeof contents.v === "number" && contents.v > FORMAT) throw new NewerFileError();
  group.raw = contents;
  if (Number.isSafeInteger(contents.revision) && (contents.revision as number) >= 0) group.revision = contents.revision as number;
  if (isObject(contents.sections)) {
    for (const [tag, part] of Object.entries(contents.sections)) if (isText(part)) group.sections.set(tag, part);
  }
  return group;
}

/** `savedAt` is when the server stored this version (see readFile). */
export function openSection(group: GroupFile, fileId: string, itemKey: string, savedAt: number): Section {
  const { tag, key } = sectionKeys(fileId, itemKey);
  const part = group.sections.get(tag);
  if (part === undefined) return { kind: "none" };
  let contents: unknown;
  try {
    contents = decryptPart(part, key);
  } catch {
    return { kind: "damaged" };
  }
  const state = readFile(contents, savedAt);
  const to = isObject(contents) ? readPointer(contents.movedTo) : null;
  return to ? { kind: "moved", to, state } : { kind: "here", state };
}

/**
 * What to encrypt, with these sections written again. Give all that this
 * person can open, changed or not: if only the changed ones were different,
 * others could see which those are. A section never gets smaller, as that
 * would show that little happened.
 */
export function writeGroup(
  group: GroupFile,
  fileId: string,
  sections: { itemKey: string; state: StateFile; movedTo?: GroupPointer }[]
): Record<string, unknown> {
  const written = new Map(group.sections);
  for (const { itemKey, state, movedTo } of sections) {
    const { tag, key } = sectionKeys(fileId, itemKey);
    written.set(tag, encryptPart({ ...writeFile(state), movedTo }, key, CELL_BYTES, sizeOf(written.get(tag))));
  }
  // By tag, so that their order doesn't say which is the newest.
  const sorted = [...written].sort(([a], [b]) => (a < b ? -1 : 1));
  return { ...group.raw, v: FORMAT, revision: group.revision + 1, sections: Object.fromEntries(sorted) };
}

function sizeOf(part: string | undefined): number {
  if (part === undefined) return 0;
  try {
    return fromBase64(part).length;
  } catch {
    return 0;
  }
}

export const groupSize = (contents: unknown): number => new TextEncoder().encode(JSON.stringify(contents)).length;

/** For an item that wasn't in a group file before. */
export const newSection = (): StateFile => emptyFile();
