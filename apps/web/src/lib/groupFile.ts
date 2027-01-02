import { decryptPart, deriveFrom, encryptPart, fromBase64 } from "@schedule-app/crypto";
import { CheckoffFileSchema, type CheckoffFile } from "@schedule-app/shared";
import { emptyFile, NewerFileError, readFile, saltFrom, writeFile, type StateFile } from "./stateFile.js";

/**
 * A file that people who share items have in common (docs/plans/checkoffs.md,
 * "Group files"). It has a section for each item, encrypted with a key that
 * only comes from the item's own key. Whoever can't open a section carries it
 * along as it is.
 *
 * This is only the format. Nothing here reads or saves.
 */

export interface GroupFile {
  raw: Record<string, unknown>;
  /** It was made for items that got a code, or that had to move, and nothing
   * is added to it. Only a hint: whoever has the file can change this. */
  closed: boolean;
  /** By tag. */
  sections: Map<string, string>;
}

/** What an item's section says. */
export type Section =
  | { kind: "none" }
  /** It is there, but can't be read: it was damaged. */
  | { kind: "damaged" }
  /** The item is in another file now. */
  | { kind: "moved"; to: CheckoffFile }
  | { kind: "here"; state: StateFile };

const FORMAT = 1;
export const LEAST_BYTES = 1024;
/** The most that is doubled. Twice this wouldn't fit in a file. */
const MOST_DOUBLED = 64 * 1024;
/** Once a file is this big, newly shared items start another one. */
export const FULL_BYTES = 64 * 1024;
const TAG_BYTES = 9;
/** What an item is called in its own section, where its id says nothing. */
export const ITEM = "i";

/** What a section takes that needs this much: 1, 2, 4, 8 KB and so on. Others
 * in the file can see it grow, so that should be rare. */
export function sectionSize(needed: number): number {
  let size = LEAST_BYTES;
  while (size < needed && size < MOST_DOUBLED) size *= 2;
  return Math.max(size, Math.ceil(needed / LEAST_BYTES) * LEAST_BYTES);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** An item's name in the file `fileId`, and the key of its section there. In
 * another file both are different. */
export function sectionKeys(fileId: string, itemKey: string): { tag: string; key: string } {
  return {
    tag: deriveFrom(itemKey, fileId, "section-tag", TAG_BYTES),
    key: deriveFrom(itemKey, fileId, "section-key"),
  };
}

export const emptyGroup = (): GroupFile => ({ raw: {}, closed: false, sections: new Map() });

/** The file as it was decrypted. What isn't a section is left out. */
export function readGroup(contents: unknown): GroupFile {
  const group = emptyGroup();
  if (!isObject(contents)) return group;
  if (typeof contents.v === "number" && contents.v > FORMAT) throw new NewerFileError();
  group.raw = contents;
  group.closed = contents.closed === true;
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
  const moved = isObject(contents) ? CheckoffFileSchema.safeParse(contents.movedTo) : null;
  return moved?.success ? { kind: "moved", to: moved.data } : { kind: "here", state: readFile(contents, savedAt, saltFrom(itemKey)) };
}

/** What goes in a section: what is known of the item, or where it went. */
export interface NewSection {
  itemKey: string;
  state?: StateFile;
  movedTo?: CheckoffFile;
}

/**
 * What to encrypt, with these sections written again. Give all that this
 * person can open, changed or not: if only the changed ones were different,
 * others could see which those are. A section never gets smaller, as that
 * would show that little happened. Only what is left of one that moved does.
 */
export function writeGroup(
  group: GroupFile,
  fileId: string,
  sections: readonly NewSection[]
): Record<string, unknown> {
  const written = new Map(group.sections);
  for (const { itemKey, state, movedTo } of sections) {
    const { tag, key } = sectionKeys(fileId, itemKey);
    const before = movedTo ? 0 : sizeOf(written.get(tag));
    const contents = movedTo ? { movedTo } : writeFile(state ?? newSection(itemKey));
    written.set(tag, encryptPart(contents, key, (needed) => Math.max(sectionSize(needed), before)));
  }
  // By tag, so that their order doesn't say which is the newest.
  const sorted = [...written].sort(([a], [b]) => (a < b ? -1 : 1));
  return { ...group.raw, v: FORMAT, closed: group.closed || undefined, sections: Object.fromEntries(sorted) };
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
export const newSection = (itemKey: string): StateFile => emptyFile(saltFrom(itemKey));
