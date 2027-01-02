import { encryptEnvelope, decryptEnvelope } from "@schedule-app/crypto";
import {
  BATCH_READ_LIMIT,
  CapabilityTokenSchema,
  SharedCapabilitySchema,
  type CheckoffFile,
  type EncryptedEnvelope,
  type EventContent,
  type NestedItem,
  type SharedCapability,
} from "@schedule-app/shared";
import { readEventContent, storedContent, titleOf } from "./eventContent.js";
import { apiFetch, ApiError } from "./http.js";
import { readDetails, type ItemDetails, type TagDefinition } from "./itemDetails.js";
import { isForEvent } from "./itemKind.js";
import type { TagChange } from "./tags.js";
import { entriesAfter, type EntryChange } from "./lists.js";
import { ChangedElsewhereError, mergeChanges, withHistory } from "./mergeChanges.js";
import type { Session } from "./session.js";
import {
  knownKeyring,
  loadKeyring,
  findEntry,
  isEntryFor,
  addKeyringEntry,
  addNestedEntries,
  removeKeyringEntry,
  isPresentable,
  newEventKey,
  tagsIn,
  checkRoom,
  KeyringFullError,
  type KeyringEntry,
} from "./keyring.js";

export interface DecryptedEvent extends EventContent {
  id: string;
  updatedAt?: string;
  /** Whether this account holds an edit capability. The UI uses this to
   * decide what to offer; the server enforces it regardless. */
  canEdit: boolean;
  /** How this person organises it, from their keyring. Not part of the
   * content: see toContent. */
  privateDetails?: ItemDetails;
}

/** One that is on the timeline. The others are goals. */
export type ScheduledEvent = DecryptedEvent & { startTime: string };

/** An event this account holds but can't show: its key doesn't open it, or
 * its content isn't usable. Listed so it can still be removed. */
export interface UnreadableEvent {
  id: string;
  /** Its title, when that much can be read. */
  title?: string;
  updatedAt?: string;
}

/** Exactly what gets encrypted: the event with `changes`, without the
 * client-side bookkeeping. Everyone who holds the event can read it, so the
 * private details must never be in it. */
export function toContent(event: DecryptedEvent, changes: Partial<EventContent> = {}): EventContent {
  const { id: _id, updatedAt: _updatedAt, canEdit: _canEdit, privateDetails: _details, ...content } = event;
  return storedContent(content, changes);
}

interface EventList {
  events: DecryptedEvent[];
  unreadable: UnreadableEvent[];
}

/** With the nonce of each event's envelope, which tells its versions apart. */
interface ReadEntries extends EventList {
  nonces: Map<string, string>;
}

/**
 * Events under the capability model. Note there is no "list my events"
 * call: the server cannot answer that. The keyring supplies which events
 * exist and the tokens to read them, and this batch-reads them.
 */
export async function listEvents(session: Session): Promise<EventList & { tags: TagDefinition[] }> {
  const keyring = await loadKeyring(session);
  const { events, unreadable } = await readEntries(session, keyring.entries);
  return { events, unreadable, tags: tagsIn(keyring) };
}

export interface EventRecord {
  id: string;
  envelope: EncryptedEnvelope;
  updatedAt?: string;
}

/** Reads what these give access to, each event once. The server limits how
 * many one request can ask for. If one of several fails, all of it does: a
 * part must not pass for the whole. */
export async function batchRead(
  session: Session,
  held: Pick<KeyringEntry, "eventId" | "viewToken">[]
): Promise<EventRecord[]> {
  const batches: (typeof held)[] = [];
  for (let i = 0; i < held.length; i += BATCH_READ_LIMIT) batches.push(held.slice(i, i + BATCH_READ_LIMIT));
  const answers = await Promise.all(
    batches.map((batch) =>
      apiFetch(session, "/events/batch-read", {
        method: "POST",
        body: { events: batch.map((e) => ({ eventId: e.eventId, token: e.viewToken })) },
      })
    )
  );
  // One event can have entries in two batches.
  const records = new Map<string, EventRecord>();
  for (const { events } of answers) for (const record of events as EventRecord[]) records.set(record.id, record);
  return [...records.values()];
}

async function readEntries(session: Session, held: KeyringEntry[]): Promise<ReadEntries> {
  const events: DecryptedEvent[] = [];
  const unreadable: UnreadableEvent[] = [];
  const nonces = new Map<string, string>();
  const entries = held.filter(isPresentable);
  const records = await batchRead(session, entries);

  // The server writes ids in lower case, whatever case they were sent in,
  // so an event can have more than one entry: the most useful one counts.
  const byId = new Map<string, KeyringEntry[]>();
  for (const entry of entries) {
    const id = entry.eventId.toLowerCase();
    byId.set(id, [...(byId.get(id) ?? []), entry]);
  }
  for (const record of records) {
    const matches = byId.get(record.id);
    if (!matches?.[0]) continue;
    const { updatedAt } = record;
    const working = matches.flatMap((entry) => {
      const opened = open(record.envelope, entry.eventKey);
      return opened ? [{ entry, raw: opened.payload }] : [];
    });
    const best = working.find(({ entry }) => entry.editToken) ?? working[0];
    // One event that can't be read must not blank the whole calendar.
    if (!best) {
      unreadable.push({ id: matches[0].eventId, updatedAt });
      continue;
    }
    const { entry, raw } = best;
    const { eventId: id } = entry;
    const content = readEventContent(raw);
    nonces.set(id, record.envelope.nonce);
    if (content) {
      const canEdit = Boolean(entry.editToken);
      events.push({ ...content, id, updatedAt, canEdit, privateDetails: readDetails(entry.details) });
    } else unreadable.push({ id, updatedAt, title: titleOf(raw) });
  }
  return { events, unreadable, nonces };
}

export async function createEvent(
  session: Session,
  content: EventContent,
  tags?: TagChange,
  parent?: string
): Promise<DecryptedEvent> {
  // A fresh per-event key, so this event can later be shared without
  // exposing anything else the account holds.
  const eventKey = newEventKey();
  const body = await apiFetch(session, "/events", {
    method: "POST",
    body: { envelope: encryptEnvelope(content, eventKey, "event") },
  });

  // The tokens are returned exactly once and cannot be re-fetched, so the
  // keyring write must happen now.
  const { id: eventId } = body.event;
  const { viewToken, editToken } = body;
  try {
    await addKeyringEntry(session, { eventId, viewToken, editToken, eventKey }, undefined, tags, parent);
  } catch (err) {
    // It would stay on the server with nobody able to reach it. After any
    // other error the keyring may have been saved.
    if (err instanceof KeyringFullError) {
      await apiFetch(session, `/events/${eventId}`, { method: "DELETE", capability: editToken }).catch(() => {});
    }
    throw err;
  }

  return { ...content, id: eventId, canEdit: true };
}

async function editableEntry(session: Session, eventId: string, action: string): Promise<KeyringEntry> {
  const entry = await findEntry(session, eventId);
  if (!entry?.editToken) throw new Error(`You don't have permission to ${action} this event.`);
  return entry;
}

/** An event as it is stored now, and which version that is. */
async function readEvent(session: Session, eventId: string): Promise<{ event: DecryptedEvent; nonce: string }> {
  const { entries } = await knownKeyring(session);
  const { events, unreadable, nonces } = await readEntries(
    session,
    entries.filter((e) => isEntryFor(e, eventId))
  );
  const [event] = events;
  if (event) return { event, nonce: nonces.get(event.id)! };
  throw new ChangedElsewhereError(
    unreadable.length > 0
      ? "This event was changed on another device and can't be read any more, so your change wasn't saved."
      : "This event has been deleted, so your change wasn't saved."
  );
}

/** Events as they are stored now. Those that can't be read are left out. */
export async function readEvents(session: Session, ids: readonly string[]): Promise<DecryptedEvent[]> {
  const { entries } = await knownKeyring(session);
  return (await readEntries(session, entries.filter((e) => ids.some((id) => isEntryFor(e, id))))).events;
}

/** How often a save starts again because another device got in between. */
const SAVE_ATTEMPTS = 5;

/**
 * Saves `changes`, made to `base`: the event as this device last read it.
 * They are applied to the event as it is stored now, so what another device
 * changed meanwhile stays (see mergeChanges). The server refuses the save if
 * that is no longer the stored version, and then it starts again.
 *
 * Resolves to what was changed in the stored event.
 */
export function updateEvent(
  session: Session,
  base: DecryptedEvent,
  changes: Partial<EventContent>
): Promise<Partial<EventContent>> {
  return save(session, base.id, (latest) => mergeChanges(base, changes, latest));
}

/** Changes the entries of a list, as it is stored by then. Resolves to its
 * entries after that, and to why some of the changes couldn't be made. */
export async function changeEntries(session: Session, listId: string, changes: EntryChange[]) {
  let result: ReturnType<typeof entriesAfter> = { entries: [], problems: [] };
  await save(session, listId, (latest) => {
    const before = latest.entries ?? [];
    result = entriesAfter(before, changes);
    return result.entries === before ? null : { entries: result.entries };
  });
  return result;
}

/** Says in items where their check-offs are, except in those that already
 * name another file than `instead`. Returns the one that counts for each. */
export async function setCheckoffFile(
  session: Session,
  eventIds: readonly string[],
  file: CheckoffFile,
  instead?: string
): Promise<CheckoffFile[]> {
  const { entries } = await knownKeyring(session);
  // All at once: there can be a hundred, and the server limits requests.
  const read = await readEntries(session, entries.filter((e) => eventIds.some((id) => isEntryFor(e, id))));
  const result: CheckoffFile[] = [];
  for (const eventId of eventIds) {
    const event = read.events.find(({ id }) => id.toLowerCase() === eventId.toLowerCase());
    let used = file;
    await save(
      session,
      eventId,
      ({ checkoffFile }) => {
        used = checkoffFile && checkoffFile.eventId !== instead ? checkoffFile : file;
        return used === file ? { checkoffFile: file } : null;
      },
      event && { event, nonce: read.nonces.get(event.id)! }
    );
    result.push(used);
  }
  return result;
}

/** Saves what `changesTo` gives for the event as it is stored now. Null
 * leaves it as it is. `read` is for one that was read just before. */
async function save(
  session: Session,
  eventId: string,
  changesTo: (latest: DecryptedEvent) => Partial<EventContent> | null,
  read?: { event: DecryptedEvent; nonce: string }
): Promise<Partial<EventContent>> {
  const entry = await editableEntry(session, eventId, "edit");
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    const { event: latest, nonce } = (attempt === 0 && read) || (await readEvent(session, eventId));
    const changed = changesTo(latest);
    if (changed === null) return {};
    const merged = withHistory(changed, latest, new Date());
    const content = toContent(latest, merged);
    try {
      await apiFetch(session, `/events/${eventId}`, {
        method: "PUT",
        capability: entry.editToken,
        body: { envelope: encryptEnvelope(content, entry.eventKey, "event"), expectedNonce: nonce },
      });
      return merged;
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 409)) throw err;
    }
  }
  throw new Error("This event keeps being changed on another device, so your change wasn't saved. Try again.");
}

/** Deletes the event for everyone who holds it. */
export async function deleteEvent(session: Session, eventId: string): Promise<void> {
  const entry = await editableEntry(session, eventId, "delete");
  await apiFetch(session, `/events/${eventId}`, { method: "DELETE", capability: entry.editToken });
  await removeKeyringEntry(session, eventId);
}

/**
 * Removes an event from this account's schedule only, by dropping the
 * keyring entry. The event is untouched for everyone else -- this is what a
 * view-only holder gets instead of "delete".
 */
export async function leaveEvent(session: Session, eventId: string): Promise<void> {
  await removeKeyringEntry(session, eventId);
}

/**
 * Share codes carry the capability AND the event key together, because the
 * server holds neither and so cannot supply the key to a late joiner (see
 * docs/ARCHITECTURE.md). That makes the code itself the secret: anyone it
 * is forwarded to gains the same access, which is why the UI must present
 * it as sensitive rather than as a convenience link.
 */
export type ShareCodePayload = Omit<SharedCapability, "editToken">;

export function encodeShareCode(payload: ShareCodePayload): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const NOT_A_CODE = "That doesn't look like a valid event code.";

export function decodeShareCode(code: string): ShareCodePayload {
  let payload: unknown;
  try {
    const normalised = code.trim().replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalised + "=".repeat((4 - (normalised.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error(NOT_A_CODE);
  }
  // First, because a newer version may also write the rest differently.
  if (typeof payload === "object" && payload !== null && !isForEvent(payload)) {
    throw new Error(
      "That code is for something this version of the app can't show. Reload the page to update the app, then try again."
    );
  }
  const parsed = SharedCapabilitySchema.omit({ editToken: true }).safeParse(payload);
  if (!parsed.success) throw new Error(NOT_A_CODE);
  return parsed.data;
}

/** Mints a reusable view capability and packages it with the event key. */
export async function createShareCode(session: Session, eventId: string): Promise<string> {
  const entry = await editableEntry(session, eventId, "share");
  const body = await apiFetch(session, `/events/${eventId}/capabilities`, {
    method: "POST",
    capability: entry.editToken,
    body: { level: "view", expiresAt: null },
  });
  return encodeShareCode({ eventId, viewToken: body.token, eventKey: entry.eventKey });
}

/** Whether a token gives access to an event. Anything but a clear "no",
 * such as being offline, is an error rather than an answer. */
async function tokenWorks(session: Session, eventId: string, token: string): Promise<boolean> {
  if (!CapabilityTokenSchema.safeParse(token).success) return false;
  try {
    await apiFetch(session, `/events/${eventId}`, { capability: token });
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return false;
    throw err;
  }
}

/** What is in it, or null if this key doesn't open it. */
function open(envelope: EncryptedEnvelope, eventKey: string): { payload: unknown } | null {
  try {
    return { payload: decryptEnvelope(envelope, eventKey) };
  } catch {
    return null;
  }
}

const opens = (envelope: EncryptedEnvelope, eventKey: string) => open(envelope, eventKey) !== null;

const NOT_SHARED = "That isn't valid, or the event is no longer shared.";

/**
 * Records a capability received from someone else -- via an invitation or
 * an event code -- so the event shows up like any other. It is stored only
 * if it works, so a bad one fails now with a clear message rather than
 * appearing to succeed; and what this account already holds for the event
 * is replaced only if it no longer works.
 */
export async function acceptSharedEvent(session: Session, shared: SharedCapability): Promise<void> {
  const { eventId } = shared;
  let envelope: EncryptedEnvelope;
  try {
    envelope = (await apiFetch(session, `/events/${eventId}`, { capability: shared.viewToken })).event.envelope;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) throw new Error(NOT_SHARED);
    throw err;
  }
  if (!opens(envelope, shared.eventKey)) throw new Error(NOT_SHARED);

  const editToken =
    shared.editToken && (await tokenWorks(session, eventId, shared.editToken)) ? shared.editToken : undefined;
  await addKeyringEntry(
    session,
    { ...shared, editToken },
    {
      token: (token) => tokenWorks(session, eventId, token),
      key: (eventKey) => opens(envelope, eventKey),
    }
  );
}

/** Which of these can be read with what they hold. */
async function readableIds(
  session: Session,
  held: Pick<KeyringEntry, "eventId" | "viewToken" | "eventKey">[]
): Promise<Set<string>> {
  const keys = new Map(held.map((e) => [e.eventId.toLowerCase(), e.eventKey]));
  const records = await batchRead(session, held);
  return new Set(records.filter((r) => opens(r.envelope, keys.get(r.id) ?? "")).map((r) => r.id));
}

/** The same as acceptSharedEvent, with the items that came along. Those that
 * no longer work are left out. */
export async function acceptSharedEvents(
  session: Session,
  shared: SharedCapability,
  nested: NestedItem[]
): Promise<void> {
  if (nested.length === 0) return acceptSharedEvent(session, shared);
  const keyring = await loadKeyring(session);
  const entries = keyring.entries.filter(isPresentable);
  const isNew = ({ eventId }: { eventId: string }) => !entries.some((e) => isEntryFor(e, eventId));
  // First, so that it isn't added without what came along.
  checkRoom(keyring, [shared, ...nested].filter(isNew).length);
  await acceptSharedEvent(session, shared);
  const held = entries.filter((e) => nested.some((item) => isEntryFor(e, item.eventId)));
  const [usable, working] = [await readableIds(session, nested), await readableIds(session, held)];
  const broken = new Set([...usable].filter((id) => !working.has(id)));
  await addNestedEntries(session, shared.eventId, nested, usable, broken);
}

/** Redeems an event code. */
export async function redeemShareCode(session: Session, code: string): Promise<string> {
  const payload = decodeShareCode(code);
  await acceptSharedEvent(session, payload);
  return payload.eventId;
}
