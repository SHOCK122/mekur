import { decryptEnvelope, encryptEnvelope } from "@schedule-app/crypto";
import { EVENT_CACHE_PREFIX, loadEventCache } from "./eventCache.js";
import { readEvents, type DecryptedEvent } from "./events.js";
import {
  isGroupKey,
  knownShared,
  namesIn,
  prepareToShare,
  sharedItems,
  syncShared,
  type SharedItem,
  type SharedResult,
  type SharedState,
  type SharedStates,
} from "./groupFileSync.js";
import { ITEM } from "./groupFile.js";
import { ApiError } from "./http.js";
import { createItem, readItem, removeItem, saveItem, type Stored } from "./itemStore.js";
import { checkoffPointerIn, knownKeyring, loadKeyring, setCheckoffPointer, type ItemAccess } from "./keyring.js";
import { loadSession, type Session } from "./session.js";
import {
  addHistory,
  applyChanges,
  changeId,
  dropItem,
  emptyFile,
  fileSize,
  fold,
  isPrivatePlace,
  lastChange,
  makeRoom,
  MAX_FILE_BYTES,
  ME,
  newestOf,
  NewerFileError,
  nextStamp,
  readChange,
  readFile,
  renamed,
  saltFrom,
  writeFile,
  type Archive,
  type Change,
  type CheckState,
  type Stamp,
  type StateFile,
} from "./stateFile.js";

/**
 * Saving the private check-off file (docs/plans/checkoffs.md, "Saving").
 *
 * A change is first put on this device's waiting list. A save reads the
 * newest file, applies what is waiting, and stores the result only if that
 * is still the newest. Only then does a change leave the list. So a change
 * is always in at least one of the two, and being in both does no harm.
 */

// --- The waiting list ------------------------------------------------------

/**
 * Each change is stored under its own key: two tabs that add or remove at
 * the same moment can't undo each other, with or without a lock. Encrypted
 * with the account's key, so that what stays after signing out can't be read.
 */
const WAITING_PREFIX = "schedule-app:waiting:";
/** Under the cache's prefix, so that it goes when signing out. */
const deviceKey = (userId: string) => `${EVENT_CACHE_PREFIX}${userId}:device`;

const waitingKey = (userId: string, id = "") => `${WAITING_PREFIX}${userId}:${id}`;

const random = (length: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (n) => "0123456789abcdefghijklmnopqrstuv"[n & 31]).join("");

/** Tells this device's changes apart from others'. Inside the encryption
 * only, and not derived from anything about the device. Each account has its
 * own, so that nobody can tell that two of them use the same device. */
function deviceName(userId: string): string {
  const stored = localStorage.getItem(deviceKey(userId));
  if (stored && /^[0-9a-v]{8}$/.test(stored)) return stored;
  const name = random(8);
  localStorage.setItem(deviceKey(userId), name);
  return name;
}

function waitingKeys(userId: string): string[] {
  const prefix = waitingKey(userId);
  return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(
    (key): key is string => key?.startsWith(prefix) === true
  );
}

/** What hasn't reached the server yet. What can't be read is skipped, and
 * stays. */
export function waitingChanges(session: Session): Change[] {
  return waitingKeys(session.userId).flatMap((key) => {
    try {
      const change = readChange(decryptEnvelope(JSON.parse(localStorage.getItem(key)!), session.encryptionKey));
      return change ? [change] : [];
    } catch {
      return [];
    }
  });
}

/** Tells changes made in two tabs in the same millisecond apart. */
const TAB = crypto.getRandomValues(new Uint16Array(1))[0]!;
/** The last one this tab gave out, for each account. What a person looks at
 * may not have the last change yet when that has just been saved. */
const lastStamps = new Map<string, Stamp>();

/**
 * Records a change on this device. Throws if that fails, so call it before
 * showing the change. `file` is what the person was looking at.
 */
export function addChange(
  session: Session,
  file: StateFile,
  what: { item: string; occurrence?: string; state: CheckState }
): Change {
  try {
    const last = lastStamps.get(session.userId);
    const stamp = nextStamp(Date.now(), file, [...waitingChanges(session), ...(last ? [last] : [])]);
    lastStamps.set(session.userId, stamp);
    const device = deviceName(session.userId);
    const id = changeId(device, stamp, TAB);
    const change: Change = { id, occurrence: "", ...what, person: ME, by: ME, ...stamp, device };
    localStorage.setItem(
      waitingKey(session.userId, id),
      JSON.stringify(encryptEnvelope(change, session.encryptionKey, "waiting"))
    );
    return change;
  } catch {
    throw new Error("This device has no room to remember that, so nothing was changed.");
  }
}

/** Forgets what hasn't been saved, for good. Only when the person says so. */
export function discardWaiting(userId: string): void {
  for (const key of waitingKeys(userId)) localStorage.removeItem(key);
}

// --- The copy on this device -----------------------------------------------

/** Removed along with the events when signing out. */
const copyKey = (userId: string) => `${EVENT_CACHE_PREFIX}${userId}:checkoffs`;

interface Copy {
  /** Which file it is a copy of. */
  eventId: string;
  savedAt: number;
  contents: unknown;
}

function readCopy(userId: string): Copy | null {
  try {
    const copy = JSON.parse(localStorage.getItem(copyKey(userId)) ?? "null") as Copy | null;
    return copy && typeof copy.eventId === "string" && Number.isFinite(copy.savedAt) ? copy : null;
  } catch {
    return null;
  }
}

/** Only while this account is signed in here: a save that ends after signing
 * out stores nothing. */
function keepCopy(userId: string, copy: Copy): void {
  if (loadSession()?.userId !== userId) return;
  try {
    localStorage.setItem(copyKey(userId), JSON.stringify(copy));
  } catch {
    // Only needed offline, and against an older version from the server.
  }
}

/** Whether what is stored under `key` is part of what the two below give. */
export function isCheckoffKey(userId: string, key: string): boolean {
  return key === copyKey(userId) || key.startsWith(waitingKey(userId)) || isGroupKey(userId, key);
}

/** The check-offs as this device last knew them, with what is waiting. */
export function knownCheckoffs(session: Session): StateFile {
  const copy = readCopy(session.userId);
  let file = emptyFile();
  try {
    if (copy) file = readFile(copy.contents, copy.savedAt);
  } catch {
    // From a newer version of the app, used on this device before.
  }
  applyChanges(file, waitingChanges(session));
  return file;
}

/** The same for shared items, by id. */
export function knownSharedStates(session: Session, events: readonly DecryptedEvent[]): SharedStates {
  const states = knownShared(session, events);
  applyToShared(session, states, waitingChanges(session));
  return states;
}

/** Applies changes made here, to those that are of shared items. */
export function applyToShared(session: Session, states: SharedStates, changes: readonly Change[]): void {
  for (const change of changes) {
    const state: SharedState | undefined = states.get(change.item);
    if (state && change.state !== "dismissed") applyChanges(state.file, [renamed(change, namesIn(session, change.item))]);
  }
}

// --- The server ------------------------------------------------------------

/** Whether this account has a file, or something waiting to be in one. */
export async function usesCheckoffs(session: Session, events: readonly DecryptedEvent[] = []): Promise<boolean> {
  if (events.some((event) => event.checkoffFile)) return true;
  return waitingKeys(session.userId).length > 0 || checkoffPointerIn(await knownKeyring(session)) !== null;
}

/** Where this account's file is, made now if there is none. Of two devices
 * that make one at once, the first to save the keyring wins. Nothing is put
 * in a file before that, so nothing is lost with the other one. */
async function findFile(session: Session): Promise<ItemAccess> {
  const known = checkoffPointerIn(await knownKeyring(session)) ?? checkoffPointerIn(await loadKeyring(session));
  return known ?? replaceFile(session, undefined, writeFile(emptyFile()));
}

async function replaceFile(session: Session, gone: string | undefined, contents: unknown): Promise<ItemAccess> {
  const created = await createItem(session, contents);
  let used: ItemAccess;
  try {
    used = await setCheckoffPointer(session, created, gone);
  } catch (err) {
    // If only the answer was lost, the keyring points to it: then it stays.
    const now = await loadKeyring(session).then(checkoffPointerIn, () => created);
    if (now?.eventId !== created.eventId) await removeItem(session, created);
    throw err;
  }
  if (used.eventId !== created.eventId) await removeItem(session, created);
  return used;
}

// --- Saving ----------------------------------------------------------------

export interface Checkoffs {
  file: StateFile;
  /** The server had an older version than this device, or a damaged one. The
   * device's own copy was used instead. */
  restored: boolean;
  /** What is known of shared items, by id. Their state isn't in `file`. */
  shared: SharedStates;
  /** Why some changes to shared items weren't saved. All else was. */
  problem: string | null;
}

const SAVE_ATTEMPTS = 5;

/**
 * Reads the newest check-offs, and saves what is waiting on this device. If
 * it fails, everything that was waiting still is. `events` say which items
 * are shared.
 */
export function syncCheckoffs(
  session: Session,
  events: readonly DecryptedEvent[] = loadEventCache(session.userId) ?? []
): Promise<Checkoffs> {
  return oneAtATime(session.userId, async () => {
    const items = await sharedItems(session, events);
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const result = await trySync(session, items);
      if (result) return result;
    }
    throw new Error("Your check-offs keep being changed on another device. They will be saved later.");
  });
}

/** Null when another device saved in between. */
async function trySync(
  session: Session,
  items: readonly SharedItem[]
): Promise<Checkoffs | null> {
  const { userId } = session;
  const done = (changes: readonly Change[]) => {
    for (const { id } of changes) localStorage.removeItem(waitingKey(userId, id));
  };
  const isShared = (change: Change) => items.some((item) => item.id === change.item);
  // Dismissing is private, also for shared items (see takeItem). Undoing that
  // concerns both files, and waits until both are saved.
  const isPrivate = (change: Change, file: StateFile | null) =>
    !isShared(change) ||
    change.state === "dismissed" ||
    (file !== null && isPrivatePlace(file, change.item, change.occurrence)) ||
    waitingChanges(session).some((c) => c.state === "dismissed" && c.item === change.item && c.occurrence === change.occurrence);
  const own = (file: StateFile | null) => waitingChanges(session).filter((change) => isPrivate(change, file));
  const sync = (privateFile: StateFile | null) =>
    syncShared(session, items, {
      waiting: waitingChanges(session).filter((change) => isShared(change) && change.state !== "dismissed"),
      privateFile,
      saved: (changes) => done(changes.filter((change) => !isPrivate(change, privateFile))),
    });
  /** `others` are changes to shared items that are still waiting. */
  const result = ({ file, restored }: Pick<Checkoffs, "file" | "restored">, shared: SharedResult) => ({
    file,
    restored: restored || shared.restored,
    shared: shared.states,
    problem: waitingChanges(session).some(({ item }) => shared.unsaved.has(item))
      ? "What you checked off in a shared item couldn't be saved. It is kept on this device. Reloading the page may help."
      : null,
  });

  // Nobody gets a private file for what they share.
  if (items.length > 0 && own(null).length === 0 && !checkoffPointerIn(await knownKeyring(session))) {
    const shared = await sync(null);
    return shared && result({ file: emptyFile(), restored: false }, shared);
  }

  let item = await findFile(session);
  let stored = await readItem(session, item);
  if (!stored) {
    // Another device may have replaced it.
    item = checkoffPointerIn(await loadKeyring(session)) ?? item;
    stored = await readItem(session, item);
  }
  const copy = readCopy(userId);
  if (!stored) {
    // Gone from the server. What this device knows starts a new one.
    const contents = copy?.eventId === item.eventId ? copy.contents : writeFile(emptyFile());
    const next = await replaceFile(session, item.eventId, contents);
    if (copy) keepCopy(userId, { ...copy, eventId: next.eventId });
    return null;
  }

  const { file, restored } = newest(stored, copy?.eventId === item.eventId ? copy : null, saltFrom(item.eventKey), items);
  // First, so that what moves to a group file is there before it goes here.
  const shared = await sync(file);
  if (!shared) return null;
  const waiting = own(file).filter((change) => change.state === "dismissed" || !shared.unsaved.has(change.item));
  const dropShared = () => items.filter(({ id, entries }) => shared.states.has(id) && dropItem(file, id, entries)).length > 0;
  const moved = dropShared();

  if (waiting.length === 0 && !restored && !moved) {
    keepCopy(userId, { eventId: item.eventId, savedAt: stored.savedAt, contents: stored.contents });
    return result({ file, restored }, shared);
  }

  // A dismissal from before something that only the group file knows of.
  const isOver = ({ item, occurrence, state, time, count }: Change) => {
    const group = state === "dismissed" ? shared.states.get(item) : undefined;
    const last = group && lastChange(group.file, ITEM, occurrence, group.person);
    return last ? last.time > time || (last.time === time && last.count > count) : false;
  };
  applyChanges(file, waiting.filter((change) => !isOver(change)));
  fold(file);
  // What is in the history now and no longer dismissed.
  dropShared();
  const archives = await moveHistory(session, file);
  file.revision += 1;
  const contents = writeFile(file);
  let saved: Awaited<ReturnType<typeof saveItem>>;
  try {
    saved = await saveItem(session, item, contents, stored.nonce);
  } catch (err) {
    // Without a clear refusal (an error from a proxy isn't one) it may have
    // been saved after all, and then the file points to the new archive.
    if (err instanceof ApiError && err.status < 500 && archives) await removeItem(session, archives.added);
    throw err;
  }
  if (!saved) {
    if (archives) await removeItem(session, archives.added);
    return null;
  }
  const { savedAt } = saved;
  keepCopy(userId, { eventId: item.eventId, savedAt, contents });
  done(waiting);
  if (archives?.replaced) await removeItem(session, archives.replaced);
  return result({ file: readFile(JSON.parse(JSON.stringify(contents)), savedAt), restored }, shared);
}

/** See newestOf. `salt` is for one in the first format, so that the two can
 * be compared. What is shared since isn't missing from the server's. */
function newest(
  stored: Stored,
  copy: Copy | null,
  salt: string,
  shared: readonly SharedItem[]
): Pick<Checkoffs, "file" | "restored"> {
  const own = () => {
    const mine = readFile(copy!.contents, copy!.savedAt, salt);
    for (const { id, entries } of shared) dropItem(mine, id, entries);
    return mine;
  };
  if (stored.contents === undefined) {
    if (!copy) throw new Error("Your check-offs can't be read, so nothing was changed.");
    return newestOf(undefined, own());
  }
  const file = readFile(stored.contents, stored.savedAt, salt);
  if (!copy) return { file, restored: false };
  try {
    return newestOf(file, own());
  } catch (err) {
    if (err instanceof NewerFileError) throw err;
    return { file, restored: false };
  }
}

/**
 * Gives items a group file, so that they can be shared with `person`, by
 * their public key, or with a code if that is null. What this person checked
 * off before goes along. Call it before giving anyone access.
 */
export async function shareCheckoffs(session: Session, ids: readonly string[], person: string | null): Promise<void> {
  const all = loadEventCache(session.userId) ?? [];
  const now = await oneAtATime(session.userId, async () => {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const events = await readEvents(session, ids);
      const sources = await privateFiles(session);
      if (await prepareToShare(session, events, person, all, sources)) return readEvents(session, ids);
    }
    throw new Error("This item keeps being changed on another device. Try again.");
  });
  // Takes it out of the private file. If that fails now, the next one does.
  const others = all.filter((event) => !now.some(({ id }) => id === event.id));
  await syncCheckoffs(session, [...others, ...now]).catch(() => {});
}

/** All private files, the oldest first. If the newest can't be read, what is
 * in it goes along with the next save that can (see syncShared). What is in an
 * older one that can't be read is lost to the shared item, as it is to this
 * person. */
async function privateFiles(session: Session): Promise<StateFile[]> {
  const item = checkoffPointerIn(await knownKeyring(session));
  const stored = item && (await readItem(session, item));
  if (!stored || stored.contents === undefined) return [];
  const file = readFile(stored.contents, stored.savedAt, saltFrom(item.eventKey));
  return [...(await readOlder(session, file.archives)).reverse(), file];
}

/**
 * Moves the oldest history to another item when the file is full. That is
 * always a new one, holding what the last one had if there is room: until
 * the file itself is saved, nothing points to it, so an interrupted save
 * can't leave an older file that disagrees.
 */
async function moveHistory(session: Session, file: StateFile): Promise<{ added: Archive; replaced?: Archive } | null> {
  const moved = makeRoom(file);
  if (!moved) return null;
  let older = emptyFile(file.salt);
  let { years, lists } = moved;
  let replaced = file.archives.at(-1);
  if (replaced) {
    const last = await readItem(session, replaced);
    if (last?.contents === undefined) replaced = undefined;
    else {
      older = readFile(last.contents, last.savedAt, file.salt);
      if (!addHistory(older, moved) || fileSize(older) > MAX_FILE_BYTES) {
        replaced = undefined;
        older = emptyFile(file.salt);
      } else {
        years = [...new Set([...replaced.years, ...years])];
        lists ||= replaced.lists;
      }
    }
  }
  if (!replaced) addHistory(older, moved);
  const added: Archive = { ...(await createItem(session, writeFile(older))), years, lists };
  file.archives = [...file.archives.filter((a) => a !== replaced), added];
  return { added, replaced };
}

/** Reads older files, newest first, for `stateIn`. They never change, so
 * each is read once. */
const olderFiles = new Map<string, StateFile>();
export async function readOlder(session: Session, archives: readonly Archive[]): Promise<StateFile[]> {
  const files: StateFile[] = [];
  for (const archive of [...archives].reverse()) {
    let file = olderFiles.get(archive.eventId);
    if (!file) {
      const stored = await readItem(session, archive);
      if (!stored || stored.contents === undefined) continue;
      file = readFile(stored.contents, stored.savedAt);
      olderFiles.set(archive.eventId, file);
    }
    files.push(file);
  }
  return files;
}

/** For signing out. */
export function forgetOlderFiles(): void {
  olderFiles.clear();
}

const queues = new Map<string, Promise<unknown>>();

/** One save at a time for an account, in all tabs. Without Web Locks (they
 * need HTTPS) only in this one: the server then refuses one of two saves. */
function oneAtATime<T>(userId: string, action: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks) return locks.request(`schedule-app:checkoffs:${userId}`, action) as Promise<T>;
  const next = (queues.get(userId) ?? Promise.resolve()).then(action, action);
  queues.set(userId, next.catch(() => {}));
  return next;
}
