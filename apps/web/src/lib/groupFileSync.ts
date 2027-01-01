import { decryptEnvelope, deriveFrom, shortHash } from "@schedule-app/crypto";
import type { CheckoffFile } from "@schedule-app/shared";
import { batchRead, setCheckoffFile, type DecryptedEvent } from "./events.js";
import { EVENT_CACHE_PREFIX } from "./deviceIds.js";
import {
  emptyGroup,
  FULL_BYTES,
  groupSize,
  ITEM,
  newSection,
  openSection,
  readGroup,
  writeGroup,
  type GroupFile,
  type NewSection,
  type Section,
} from "./groupFile.js";
import { believable, createItem, removeItem, savedTime, saveItem } from "./itemStore.js";
import { groupFileFor, isEntryFor, isGroupFile, knownKeyring, loadKeyring, setGroupFile, type KeyringEntry } from "./keyring.js";
import { loadSession, type Session } from "./session.js";
import {
  applyChanges,
  fileSize,
  fold,
  MAX_FILE_BYTES,
  mergeFile,
  newestOf,
  renamed,
  saltFrom,
  takeItem,
  type Change,
  type Names,
  type StateFile,
} from "./stateFile.js";

/**
 * Saving the files that people who share items have in common
 * (docs/plans/checkoffs.md, "Group files"). An item's content says which
 * file it is in. Everything here can be interrupted at any point, and doing
 * it again gives the same.
 */

/** An item that has a group file. */
export interface SharedItem {
  id: string;
  /** The item's own key. */
  key: string;
  /** The ids of its entries, if it is a list. */
  entries: string[];
  file: CheckoffFile;
  canEdit: boolean;
}

/** What is known of a shared item, and who this person is in it. */
export interface SharedState {
  file: StateFile;
  person: string;
}
export type SharedStates = ReadonlyMap<string, SharedState>;

type Event = Pick<DecryptedEvent, "id" | "checkoffFile" | "entries" | "canEdit">;

const nameIn = (id: string) => id.toLowerCase();
const entriesOf = (event: Event | undefined) => (event?.entries ?? []).map((entry) => entry.id);

function sharedItem(event: Event, file: CheckoffFile, key: string): SharedItem {
  return { id: nameIn(event.id), key, entries: entriesOf(event), file, canEdit: event.canEdit };
}

const keyFor = (entries: readonly KeyringEntry[], id: string) => entries.find((e) => isEntryFor(e, id))?.eventKey;

export async function sharedItems(session: Session, events: readonly Event[]): Promise<SharedItem[]> {
  const pointing = events.filter((event) => event.checkoffFile);
  if (pointing.length === 0) return [];
  const { entries } = await knownKeyring(session);
  return pointing.flatMap((event) => {
    const key = keyFor(entries, event.id);
    return key ? [sharedItem(event, event.checkoffFile!, key)] : [];
  });
}

/**
 * What this person and their devices are called in an item's section. Each
 * item has other names, so that nobody can tell from two of them that it is
 * the same person. All of someone's devices find the same. They come from the
 * account's key: whoever lets people change their password has to keep them.
 */
export function namesIn(session: Session, id: string): Names {
  const person = deriveFrom(session.encryptionKey, nameIn(id), "person", 9);
  return { item: ITEM, person, device: (name) => shortHash(person, name, 6) };
}

// --- The copies on this device ---------------------------------------------

/** One for each file. Removed when signing out. */
const copyPrefix = (userId: string) => `${EVENT_CACHE_PREFIX}${userId}:group:`;

interface Copy {
  savedAt: number;
  contents: unknown;
  /** The keys of the items in it. */
  keys: Record<string, string>;
}

function copyKeys(userId: string): string[] {
  const prefix = copyPrefix(userId);
  return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(
    (key): key is string => key?.startsWith(prefix) === true
  );
}

function readCopy(key: string): Copy | null {
  try {
    const copy = JSON.parse(localStorage.getItem(key) ?? "null") as Copy | null;
    return copy && Number.isFinite(copy.savedAt) && typeof copy.keys === "object" && copy.keys ? copy : null;
  } catch {
    return null;
  }
}

/** Whether what is stored under `key` is part of knownShared. */
export const isGroupKey = (userId: string, key: string) => key.startsWith(copyPrefix(userId));

/** Shared items as this device last knew them, without what is waiting. */
export function knownShared(session: Session, events: readonly Event[]): Map<string, SharedState> {
  const states = new Map<string, SharedState>();
  const ids = new Set(events.flatMap((event) => (event.checkoffFile ? [nameIn(event.id)] : [])));
  if (ids.size === 0) return states;
  for (const stored of copyKeys(session.userId)) {
    const copy = readCopy(stored);
    if (!copy) continue;
    try {
      const group = readGroup(copy.contents);
      for (const [id, key] of Object.entries(copy.keys)) {
        if (!ids.has(id)) continue;
        const section = openSection(group, stored.slice(copyPrefix(session.userId).length), key, copy.savedAt);
        if (section.kind === "here") states.set(id, { file: section.state, person: namesIn(session, id).person });
      }
    } catch {
      // From a newer version of the app, used on this device before.
    }
  }
  return states;
}

// --- Reading ---------------------------------------------------------------

interface Loaded {
  at: CheckoffFile;
  nonce: string;
  savedAt: number;
  group: GroupFile;
  /** It was damaged, and this device's copy is used instead. */
  restored: boolean;
}
interface Opened {
  item: SharedItem;
  in: Loaded;
  state: StateFile;
  /** It has something that the server doesn't. */
  changed: boolean;
}
interface Shared {
  files: Map<string, Loaded>;
  opened: Map<string, Opened>;
  /** Can't be read, and this device has no copy either, or can't be saved.
   * What was done to these keeps waiting, and everything else goes on: others
   * can write to these files, so one must not be able to stop the rest. */
  unreadable: Set<string>;
  /** Their file no longer exists. */
  gone: SharedItem[];
}

async function loadFiles(session: Session, pointers: readonly CheckoffFile[]): Promise<Map<string, Loaded | null>> {
  const byId = new Map(pointers.map((at) => [at.eventId, at]));
  const found = new Map<string, Loaded | null>();
  for (const { id, envelope, updatedAt } of await batchRead(session, [...byId.values()])) {
    const at = byId.get(id)!;
    const saved = savedTime(updatedAt);
    let contents: unknown;
    try {
      contents = decryptEnvelope(envelope, at.eventKey);
    } catch {
      const copy = readCopy(copyPrefix(session.userId) + id);
      const group = copy && groupIn(copy);
      found.set(id, group ? { at, nonce: envelope.nonce, savedAt: copy.savedAt, group, restored: true } : null);
      continue;
    }
    try {
      const savedAt = believable(saved, contents);
      found.set(id, { at, nonce: envelope.nonce, savedAt, group: readGroup(contents), restored: false });
    } catch {
      // From a newer version of the app, so the copy can't take its place.
      found.set(id, null);
    }
  }
  return found;
}

function groupIn(copy: Copy): GroupFile | null {
  try {
    return readGroup(copy.contents);
  } catch {
    return null;
  }
}

/** Most files that one item is followed through. */
const MAX_MOVES = 5;

/** Reads the files of these items. Where a section is older than this
 * device's copy, or damaged or missing, the copy is used. */
async function open(session: Session, items: readonly SharedItem[]): Promise<Shared> {
  const shared: Shared = { files: new Map(), opened: new Map(), unreadable: new Set(), gone: [] };
  const known = new Set<string>();
  let todo = items.map((item) => ({ item, at: item.file }));
  for (let move = 0; todo.length > 0; move++) {
    const missing = todo.map(({ at }) => at).filter(({ eventId }) => !known.has(eventId));
    if (missing.length > 0) {
      const loaded = await loadFiles(session, missing);
      for (const { eventId } of missing) {
        known.add(eventId);
        const file = loaded.get(eventId);
        if (file) shared.files.set(eventId, file);
        else if (file === null) shared.unreadable.add(eventId);
      }
    }
    const next: typeof todo = [];
    for (const { item, at } of todo) {
      const file = shared.files.get(at.eventId);
      if (!file) {
        if (shared.unreadable.has(at.eventId)) shared.unreadable.add(item.id);
        else shared.gone.push(item);
        continue;
      }
      let section: Section;
      try {
        section = openSection(file.group, at.eventId, item.key, file.savedAt);
      } catch {
        // From a newer version of the app.
        shared.unreadable.add(item.id);
        continue;
      }
      if (section.kind === "moved") {
        if (move < MAX_MOVES) next.push({ item, at: section.to });
        else shared.unreadable.add(item.id);
        continue;
      }
      const copy = readCopy(copyPrefix(session.userId) + at.eventId);
      const mine = copy && copied(copy, at.eventId, item.key);
      if (section.kind === "damaged" && !mine) {
        shared.unreadable.add(item.id);
        continue;
      }
      const { file: state, restored } = newestOf(
        section.kind === "here" ? section.state : mine ? undefined : newSection(item.key),
        mine ?? undefined
      );
      shared.opened.set(item.id, { item, in: file, state, changed: restored || file.restored });
    }
    todo = next;
  }
  return shared;
}

function copied(copy: Copy, fileId: string, itemKey: string): StateFile | null {
  try {
    const section = openSection(readGroup(copy.contents), fileId, itemKey, copy.savedAt);
    return section.kind === "here" ? section.state : null;
  } catch {
    return null;
  }
}

// --- Saving ----------------------------------------------------------------

/** Changes that stay in the log of one item. */
const MAX_ITEM_LOG = 200;

const inFile = ({ opened }: Shared, file: Loaded) => [...opened.values()].filter((one) => one.in === file);

/** Saves a file, with `changes` in place of what is known of those items.
 * All that this person can open is encrypted again. Null if another device
 * saved first. */
async function saveFile(
  session: Session,
  shared: Shared,
  file: Loaded,
  changes: readonly NewSection[] = []
): Promise<unknown> {
  const others = inFile(shared, file).filter(({ item }) => !changes.some(({ itemKey }) => itemKey === item.key));
  for (const { state } of others) {
    fold(state, MAX_ITEM_LOG);
    state.revision += 1;
  }
  const sections = [...others.map(({ item, state }) => ({ itemKey: item.key, state })), ...changes];
  const contents = writeGroup(file.group, file.at.eventId, sections);
  if (groupSize(contents) > MAX_FILE_BYTES) return TOO_BIG;
  const saved = await saveItem(session, file.at, contents, file.nonce);
  if (!saved) return null;
  Object.assign(file, { ...saved, group: readGroup(contents), restored: false });
  return contents;
}
const TOO_BIG = Symbol("too big");
/** Nothing that this device can do makes room. */
class FullError extends Error {
  constructor() {
    super("Shared check-offs don't fit any more, so they weren't saved.");
  }
}

/** A new file with these items, which nothing points to yet. */
async function createFile(session: Session, sections: readonly NewSection[], closed: boolean): Promise<CheckoffFile> {
  // Its id is part of the sections' keys, and only the server gives ids.
  const at = await createItem(session, writeGroup(emptyGroup(), "", []));
  try {
    const contents = writeGroup({ ...emptyGroup(), closed }, at.eventId, sections);
    if (groupSize(contents) > MAX_FILE_BYTES) throw new FullError();
    if (!(await saveItem(session, at, contents))) throw new Error("Could not save the check-offs. Try again.");
    return at;
  } catch (err) {
    await removeItem(session, at);
    throw err;
  }
}

/**
 * Moves items to a new file of their own. What they leave behind says where
 * they went. That is saved only if the file is still as it was when it was
 * copied, so nothing is lost in between. If this is interrupted after that,
 * whoever reads the old file finds the new one.
 *
 * False if another device saved first.
 */
async function moveItems(session: Session, shared: Shared, file: Loaded, moving: readonly Opened[]): Promise<boolean> {
  const to = await createFile(session, moving.map(({ item, state }) => ({ itemKey: item.key, state })), true);
  const notes = moving.map(({ item }) => ({ itemKey: item.key, movedTo: to }));
  // If this fails without an answer, it may have been saved after all. So
  // the new file stays then.
  const saved = await saveFile(session, shared, file, notes);
  if (saved === null || saved === TOO_BIG) {
    await removeItem(session, to);
    if (saved === TOO_BIG) throw new FullError();
    return false;
  }
  await pointTo(session, moving.map(({ item }) => item), to);
  return true;
}

/** Makes items themselves say where their check-offs are. All are in one file
 * now. Someone who can't edit an item leaves that to others. */
async function pointTo(session: Session, items: readonly SharedItem[], to: CheckoffFile): Promise<void> {
  for (const before of new Set(items.map((item) => item.file.eventId))) {
    const these = items.filter((item) => item.file.eventId === before && item.canEdit);
    const used = await setCheckoffFile(session, these.map(({ id }) => id), to, before);
    these.forEach((item, i) => (item.file = used[i]!));
  }
  for (const item of items) if (!item.canEdit) item.file = to;
}

/** When a file is too big, the biggest items go, as few as it takes. */
async function makeRoom(session: Session, shared: Shared, file: Loaded): Promise<boolean> {
  const sizes = new Map(inFile(shared, file).map((one) => [one, fileSize(one.state)]));
  const biggest = [...sizes.keys()].sort((a, b) => sizes.get(b)! - sizes.get(a)!);
  for (let count = 1; count <= biggest.length && file.group.sections.size > 1; count++) {
    const sections = biggest.map(({ item, state }, i) => ({ itemKey: item.key, ...(i < count ? { movedTo: file.at } : { state }) }));
    if (groupSize(writeGroup(file.group, file.at.eventId, sections)) > MAX_FILE_BYTES) continue;
    return moveItems(session, shared, file, biggest.slice(0, count));
  }
  throw new FullError();
}

/** Changes that wait on this device, and what the private file still has. */
export interface ToSave {
  waiting: readonly Change[];
  privateFile: StateFile | null;
  /** Called once these are saved. */
  saved: (changes: readonly Change[]) => void;
}

export interface SharedResult {
  states: Map<string, SharedState>;
  restored: boolean;
  /** Items whose file can't be read or written now. */
  unsaved: Set<string>;
}

/**
 * Reads the files of these items, and puts in what belongs there: changes
 * waiting here, and what the private file has from before the item was
 * shared, or from a device that didn't know yet. Null when another device
 * saved in between: then all of it has to be read again.
 */
export async function syncShared(
  session: Session,
  items: readonly SharedItem[],
  { waiting, privateFile, saved }: ToSave
): Promise<SharedResult | null> {
  const shared = await open(session, items);
  if (shared.gone.length > 0 && (await replaceGone(session, shared.gone))) return null;
  for (const one of shared.opened.values()) {
    const { item, state } = one;
    const names = namesIn(session, item.id);
    if (privateFile) {
      const left = takeItem([privateFile], item.id, item.entries, names, state.salt);
      if (left.rows.size > 0 || left.once.length > 0 || left.log.size > 0) {
        mergeFile(state, left);
        one.changed = true;
      }
    }
    const changes = waiting.filter((change) => change.item === item.id);
    if (changes.length === 0) continue;
    applyChanges(state, changes.map((change) => renamed(change, names)));
    one.changed = true;
  }

  let restored = false;
  for (const file of shared.files.values()) {
    const mine = inFile(shared, file);
    if (!mine.some(({ changed }) => changed)) continue;
    restored ||= file.restored;
    const result = await saveFile(session, shared, file);
    if (result === TOO_BIG) {
      try {
        await makeRoom(session, shared, file);
      } catch (err) {
        if (!(err instanceof FullError)) throw err;
        for (const { item } of mine) shared.unreadable.add(item.id);
        continue;
      }
    }
    if (result === null || result === TOO_BIG) return null;
    const ids = new Set(mine.map(({ item }) => item.id));
    saved(waiting.filter((change) => ids.has(change.item)));
  }
  keepCopies(session, shared);
  // After a move that was interrupted.
  for (const { item, in: file } of shared.opened.values()) {
    if (item.canEdit && item.file.eventId !== file.at.eventId) await pointTo(session, [item], file.at).catch(() => {});
  }
  const states = new Map(
    [...shared.opened].map(([id, { state }]) => [id, { file: state, person: namesIn(session, id).person }] as const)
  );
  const unsaved = new Set([...shared.unreadable, ...shared.gone.map(({ id }) => id)]);
  return { states, restored, unsaved };
}

/** Only while this account is signed in here. */
function keepCopies(session: Session, shared: Shared): void {
  if (loadSession()?.userId !== session.userId) return;
  const kept = new Set<string>();
  for (const [id, file] of shared.files) {
    const keys = Object.fromEntries(inFile(shared, file).map(({ item }) => [item.id, item.key]));
    if (Object.keys(keys).length === 0) continue;
    const stored = copyPrefix(session.userId) + id;
    kept.add(stored);
    const copy: Copy = { savedAt: file.savedAt, contents: writeGroup(file.group, id, []), keys };
    try {
      localStorage.setItem(stored, JSON.stringify(copy));
    } catch {
      // Only needed offline, and against an older version from the server.
    }
  }
  // Those that couldn't be read may be needed to restore something.
  if (shared.unreadable.size > 0 || shared.gone.length > 0) return;
  for (const stored of copyKeys(session.userId)) if (!kept.has(stored)) localStorage.removeItem(stored);
}

/** Gives items a new file when theirs was deleted, with what this device
 * knew. Whether any got one. */
async function replaceGone(session: Session, gone: readonly SharedItem[]): Promise<boolean> {
  const ids = new Set(gone.filter((item) => item.canEdit).map((item) => item.file.eventId));
  for (const fileId of ids) {
    const items = gone.filter((item) => item.canEdit && item.file.eventId === fileId);
    const copy = readCopy(copyPrefix(session.userId) + fileId);
    const sections = items.map((item) => ({ itemKey: item.key, state: (copy && copied(copy, fileId, item.key)) ?? undefined }));
    const to = await createFile(session, sections, true);
    await pointTo(session, items, to);
    // Another device was first.
    if (!items.some((item) => item.file.eventId === to.eventId)) await removeItem(session, to);
  }
  return ids.size > 0;
}

// --- Sharing ---------------------------------------------------------------

/**
 * Gives items a file before they are shared with `person`, by their public
 * key, or by a code: then it is null, as nobody knows who that is. Someone
 * who has a code must not get a file that other items are in, so these move
 * out first.
 *
 * `all` are the items this person has, and `sources` their private files,
 * the oldest first: what those say of an item goes along. False when another device saved
 * in between, and it has to start again.
 */
export async function prepareToShare(
  session: Session,
  events: readonly Event[],
  person: string | null,
  all: readonly Event[],
  sources: readonly StateFile[]
): Promise<boolean> {
  const { entries } = await knownKeyring(session);
  const fresh = events.filter((event) => !event.checkoffFile && event.canEdit);
  if (fresh.length > 0) {
    const sections = fresh.flatMap((event) => {
      const itemKey = keyFor(entries, event.id);
      if (!itemKey) return [];
      const state = takeItem(sources, nameIn(event.id), entriesOf(event), namesIn(session, event.id), saltFrom(itemKey));
      return [{ id: event.id, itemKey, state }];
    });
    const added = await addToFile(session, sections, person, all);
    // For a code, the others have to be looked at too.
    return added && (person !== null || fresh.length === events.length);
  }
  if (person !== null) return true;

  const items = await sharedItems(session, events);
  const shared = await open(session, items);
  if (shared.unreadable.size > 0 || shared.gone.length > 0 || shared.opened.size < events.length) {
    throw new Error("The check-offs of this item can't be read, so it can't be shared with a code now.");
  }
  for (const file of new Set([...shared.opened.values()].map((one) => one.in))) {
    const moving = inFile(shared, file);
    // A file that was made for a person never becomes one for a code, even
    // if it has nothing else in it: more could be added for that person. That
    // it is closed doesn't show this, as anyone in it could have written that.
    const isApart = file.group.closed && file.group.sections.size === moving.length && !isGroupFile({ entries }, file.at);
    if (!isApart && !(await moveItems(session, shared, file, moving))) return false;
  }
  // Whoever gets the code must not find the file that it was in.
  for (const { item, in: file } of shared.opened.values()) {
    if (item.file.eventId === file.at.eventId) continue;
    await pointTo(session, [item], file.at);
    if (item.file.eventId !== file.at.eventId) return false;
  }
  return true;
}

interface ToAdd extends NewSection {
  id: string;
  state: StateFile;
}

/** The first of these that fit in a file of `size` bytes: at least one. */
function fitting(sections: readonly ToAdd[], size: number): ToAdd[] {
  let count = 0;
  for (const section of sections) {
    size += groupSize(writeGroup(emptyGroup(), "", [section]));
    if (count > 0 && size > FULL_BYTES) break;
    count++;
  }
  return sections.slice(0, count);
}

async function addToFile(
  session: Session,
  sections: readonly ToAdd[],
  person: string | null,
  all: readonly Event[]
): Promise<boolean> {
  let left = sections;
  /** Once they are in a file. False when another device gave one of them
   * another file, which may not be fit for a code. */
  const added = async (these: readonly ToAdd[], to: CheckoffFile) => {
    left = left.slice(these.length);
    const used = await setCheckoffFile(session, these.map(({ id }) => id), to);
    return used.every(({ eventId }) => eventId === to.eventId);
  };

  let full: string | undefined;
  const known = person === null ? null : groupFileFor(await loadKeyring(session), person);
  if (known) {
    full = known.eventId;
    // With what this person has in it already, to encrypt that again too.
    const held = (await sharedItems(session, all)).filter((item) => item.file.eventId === known.eventId);
    const shared = await open(session, held);
    const file = shared.files.get(known.eventId) ?? (await loadFiles(session, [known])).get(known.eventId);
    const size = file ? groupSize(writeGroup(file.group, known.eventId, [])) : 0;
    if (file && !file.restored && !file.group.closed && size < FULL_BYTES) {
      const these = fitting(left, size);
      // From an earlier try, which was interrupted.
      for (const { itemKey, state } of these) {
        const there = openSection(file.group, known.eventId, itemKey, file.savedAt);
        if (there.kind === "here") mergeFile(state, there.state);
      }
      const saved = await saveFile(session, shared, file, these);
      if (saved === null || (saved !== TOO_BIG && !(await added(these, known)))) return false;
    }
  }
  while (left.length > 0) {
    const these = fitting(left, 0);
    const to = person === null ? await createFile(session, these, true) : await startFile(session, person, these, full);
    if (!to || !(await added(these, to))) return false;
    full = to.eventId;
  }
  return true;
}

/** Starts a file for what is shared with this person from now on. */
async function startFile(
  session: Session,
  person: string,
  sections: readonly NewSection[],
  full: string | undefined
): Promise<CheckoffFile | null> {
  const created = await createFile(session, sections, false);
  const used = await setGroupFile(session, person, created, full);
  if (used.eventId === created.eventId) return created;
  await removeItem(session, created);
  return null;
}
