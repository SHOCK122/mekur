import { decryptEnvelope, encryptEnvelope } from "@schedule-app/crypto";
import type { EncryptedEnvelope } from "@schedule-app/shared";
import { EVENT_CACHE_PREFIX } from "./eventCache.js";
import { apiFetch, ApiError } from "./http.js";
import { checkoffPointerIn, knownKeyring, loadKeyring, newEventKey, setCheckoffPointer, type ItemAccess } from "./keyring.js";
import { loadSession, type Session } from "./session.js";
import {
  addHistory,
  applyChanges,
  applyLogOf,
  changeId,
  emptyFile,
  fileSize,
  fold,
  makeRoom,
  MAX_FILE_BYTES,
  ME,
  NewerFileError,
  nextStamp,
  readChange,
  readFile,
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

/** Whether what is stored under `key` is part of knownCheckoffs. */
export function isCheckoffKey(userId: string, key: string): boolean {
  return key === copyKey(userId) || key.startsWith(waitingKey(userId));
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

// --- The server ------------------------------------------------------------

interface Stored {
  nonce: string;
  savedAt: number;
  /** Undefined when it can't be decrypted. */
  contents: unknown;
}

const savedTime = (updatedAt: unknown) => Date.parse(String(updatedAt)) || 0;

/**
 * When a version was saved, as far as that can be believed. The file keeps
 * the latest time it was given for good, so a server clock that is far ahead
 * for a moment would make every later change late. A day beyond both the file
 * and this device is taken for that.
 */
function believable(savedAt: number, contents: unknown): number {
  const { clock } = (contents ?? {}) as { clock?: unknown };
  const known = Math.max(Date.now(), typeof clock === "number" ? clock : 0);
  return savedAt > known + 24 * 3_600_000 ? known : savedAt;
}

async function createItem(session: Session, contents: unknown): Promise<ItemAccess> {
  const eventKey = newEventKey();
  // The same key id as an event's, so nothing in the database marks it.
  const { event, viewToken, editToken } = await apiFetch(session, "/events", {
    method: "POST",
    body: { envelope: encryptEnvelope(contents, eventKey, "event") },
  });
  return { eventId: event.id, viewToken, editToken, eventKey };
}

/** Null when it no longer exists. */
async function readItem(session: Session, item: ItemAccess): Promise<Stored | null> {
  let event: { envelope: EncryptedEnvelope; updatedAt: string };
  try {
    event = (await apiFetch(session, `/events/${item.eventId}`, { capability: item.viewToken })).event;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
  const stored = { nonce: event.envelope.nonce, savedAt: savedTime(event.updatedAt) };
  try {
    const contents = decryptEnvelope(event.envelope, item.eventKey);
    return { ...stored, savedAt: believable(stored.savedAt, contents), contents };
  } catch {
    return { ...stored, contents: undefined };
  }
}

/** For what nothing points to. A leftover takes room and does no harm. */
async function removeItem(session: Session, item: ItemAccess): Promise<void> {
  await apiFetch(session, `/events/${item.eventId}`, { method: "DELETE", capability: item.editToken }).catch(() => {});
}

/** Whether this account has a file, or something waiting to be in one. */
export async function usesCheckoffs(session: Session): Promise<boolean> {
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
}

const SAVE_ATTEMPTS = 5;

/**
 * Reads the newest check-offs, and saves what is waiting on this device. If
 * it fails, everything that was waiting still is.
 */
export function syncCheckoffs(session: Session): Promise<Checkoffs> {
  return oneAtATime(session.userId, async () => {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const result = await trySync(session);
      if (result) return result;
    }
    throw new Error("Your check-offs keep being changed on another device. They will be saved later.");
  });
}

/** Null when another device saved in between. */
async function trySync(session: Session): Promise<Checkoffs | null> {
  const { userId } = session;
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

  const { file, restored } = newest(stored, copy?.eventId === item.eventId ? copy : null, saltFrom(item.eventKey));
  const waiting = waitingChanges(session);
  if (waiting.length === 0 && !restored) {
    keepCopy(userId, { eventId: item.eventId, savedAt: stored.savedAt, contents: stored.contents });
    return { file, restored };
  }

  applyChanges(file, waiting);
  fold(file);
  const archives = await moveHistory(session, file);
  file.revision += 1;
  const contents = writeFile(file);
  let savedAt: number;
  try {
    const { event } = await apiFetch(session, `/events/${item.eventId}`, {
      method: "PUT",
      capability: item.editToken,
      body: { envelope: encryptEnvelope(contents, item.eventKey, "event"), expectedNonce: stored.nonce },
    });
    savedAt = believable(savedTime(event.updatedAt), contents);
  } catch (err) {
    // Without a clear refusal (an error from a proxy isn't one) it may have
    // been saved after all, and then the file points to the new archive.
    if (err instanceof ApiError && err.status < 500 && archives) await removeItem(session, archives.added);
    if (err instanceof ApiError && (err.status === 409 || err.status === 404)) return null;
    throw err;
  }
  keepCopy(userId, { eventId: item.eventId, savedAt, contents });
  for (const { id } of waiting) localStorage.removeItem(waitingKey(userId, id));
  if (archives?.replaced) await removeItem(session, archives.replaced);
  return { file: readFile(JSON.parse(JSON.stringify(contents)), savedAt), restored };
}

/** The server's version, unless this device has seen a newer one: then its
 * own, with the changes that only the server's has. `salt` is for one in the
 * first format, so that the two can be compared. */
function newest(stored: Stored, copy: Copy | null, salt: string): Checkoffs {
  const own = () => readFile(copy!.contents, copy!.savedAt, salt);
  if (stored.contents === undefined) {
    if (!copy) throw new Error("Your check-offs can't be read, so nothing was changed.");
    return { file: own(), restored: true };
  }
  const file = readFile(stored.contents, stored.savedAt, salt);
  if (!copy) return { file, restored: false };
  let mine: StateFile;
  try {
    mine = own();
  } catch (err) {
    if (err instanceof NewerFileError) throw err;
    return { file, restored: false };
  }
  if (mine.revision > file.revision) {
    applyLogOf(mine, file, true);
    return { file: mine, restored: true };
  }
  // Another device may have saved on top of the older version since, and
  // then the count says nothing. But a change stays in the log until it is
  // folded, so one that is in neither was lost.
  return { file, restored: applyLogOf(file, mine, false) > 0 };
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
