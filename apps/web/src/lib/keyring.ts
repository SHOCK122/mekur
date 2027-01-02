import { encryptEnvelope, decryptEnvelope, generateSymmetricKey } from "@schedule-app/crypto";
import {
  CapabilityTokenSchema,
  CheckoffFileSchema,
  EventIdSchema,
  MAX_CAPABILITY_TOKEN_LENGTH,
  MAX_KEYRING_CIPHERTEXT,
  type CheckoffFile,
  type NestedItem,
} from "@schedule-app/shared";
import { apiFetch, ApiError } from "./http.js";
import {
  changedDetails,
  changedTags,
  readDetails,
  readTags,
  type ItemDetails,
  type TagDefinition,
} from "./itemDetails.js";
import { nestingAfter, nestingProblem, treeOf, type NestingChange, type Placed } from "./nesting.js";
import { DEFAULT_TAGS, nameProblem, tidyName, withTagChange, withTags, type TagChange } from "./tags.js";
import { isForEvent, type HasItemKind } from "./itemKind.js";
import type { Session } from "./session.js";

/**
 * The keyring is the client-side index of which events this account can
 * reach. It exists because the server deliberately stores no user->event
 * association, which makes "list my events" unanswerable server-side (see
 * docs/ARCHITECTURE.md).
 *
 * It is stored server-side as a single opaque encrypted blob. Losing it
 * means losing access to every event in it -- the events remain on the
 * server, intact and permanently unreachable. Hence the version checking
 * and merge-on-conflict below: a silently dropped write is data loss, not
 * an inconvenience.
 */
export interface KeyringEntry extends HasItemKind {
  eventId: string;
  /** Always present: the minimum needed to read the event. */
  viewToken: string;
  /** Present only when this account may modify the event. */
  editToken?: string;
  /** Symmetric key for the event's content. Per-event rather than
   * per-user, so an event can be shared without sharing anything else. */
  eventKey: string;
  addedAt: string;
  /** How this person organises the event. Private: read it with readDetails,
   * and never put it in anything that is shared. */
  details?: unknown;
}

/**
 * The person's tags are kept in an entry of their own kind. Beside the
 * entries they would be lost as soon as a device still running a version
 * from before #137 saved the keyring: it writes back the entries and nothing
 * else. The id isn't an event's. It is there because older versions expect
 * every entry to have one.
 */
const TAGS_KIND = "tags";
interface TagsEntry extends HasItemKind {
  itemKind: typeof TAGS_KIND;
  eventId: string;
  tags: unknown;
}

function isTagsEntry(entry: unknown): entry is TagsEntry {
  return typeof entry === "object" && entry !== null && (entry as HasItemKind).itemKind === TAGS_KIND;
}

export interface Keyring {
  entries: KeyringEntry[];
  version: number;
  /** Length of what the server has, encrypted. */
  size: number;
  /** What a newer version keeps beside the entries. Never used here, and
   * always written back. */
  unknown?: Record<string, unknown>;
}

/** What is encrypted. Throws rather than guess: a keyring taken to be empty
 * would be saved as one, and every event in it lost. */
function readContents(raw: unknown): Pick<Keyring, "entries" | "unknown"> {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const { entries = [], ...unknown } = raw as { entries?: unknown };
    if (Array.isArray(entries)) return Object.keys(unknown).length > 0 ? { entries, unknown } : { entries };
  }
  throw new Error("Your keyring can't be read, so nothing was changed. Reload the page to update the app.");
}

/**
 * The last keyring this tab loaded or wrote, keyed by session token so a
 * sign-out/sign-in never serves one account's keyring to another. Reads
 * that only need a token or key (editing, sharing) use it instead of
 * re-downloading and re-decrypting the whole keyring every time. Writes
 * always reload first, because the version check needs the server's copy.
 */
let cache: { token: string; keyring: Keyring } | null = null;

export function clearKeyringCache(): void {
  cache = null;
}

/** Fetches the keyring from the server. */
export async function loadKeyring(session: Session): Promise<Keyring> {
  const body = await apiFetch(session, "/keyring");
  const keyring: Keyring = body.keyring
    ? { ...readContents(decryptEnvelope(body.keyring, session.encryptionKey)), version: body.version, size: body.keyring.ciphertext.length }
    : { entries: [], version: 0, size: 0 };
  cache = { token: session.token, keyring };
  return keyring;
}

/** The keyring as last loaded, or loaded now if it hasn't been. */
export async function knownKeyring(session: Session): Promise<Keyring> {
  return cache?.token === session.token ? cache.keyring : loadKeyring(session);
}

/** Whether an entry is for this event. Never for an entry of a kind this
 * version doesn't know, whatever id that has. */
export function isEntryFor(entry: KeyringEntry, eventId: string): boolean {
  return isForEvent(entry) && isSameId(entry.eventId, eventId);
}

/** This account's entry for an event, from the cached keyring if one is
 * loaded. */
export async function findEntry(session: Session, eventId: string): Promise<KeyringEntry | null> {
  const keyring = await knownKeyring(session);
  return keyring.entries.find((e) => isForEvent(e) && e.eventId === eventId) ?? null;
}

/**
 * Longest encrypted keyring that is sent. A bit less than the server takes,
 * so that the whole request stays under 1 MiB: many proxies, nginx among
 * them, refuse more than that unless they are told otherwise.
 */
export const KEYRING_LIMIT = MAX_KEYRING_CIPHERTEXT - 1024;

/** There is no room for this in the keyring. Nothing was saved. */
export class KeyringFullError extends Error {
  constructor() {
    super(
      "Your schedule is full, so this wasn't saved. Everything that was there is safe. Delete some items you no longer need, then try again."
    );
    this.name = "KeyringFullError";
  }
}

/** About what an item takes in the keyring, with room for its place. */
const ITEM_BYTES = 400;

/** Refuses this many new items if they wouldn't fit, before anything is
 * saved. */
export function checkRoom({ unknown, entries }: Keyring, items: number): void {
  if (items === 0) return;
  const bytes = new TextEncoder().encode(JSON.stringify({ ...unknown, entries })).length + items * ITEM_BYTES;
  // The authentication tag, then base64.
  if (Math.ceil((bytes + 16) / 3) * 4 > KEYRING_LIMIT) throw new KeyringFullError();
}

/**
 * Applies a change to the keyring, retrying on conflict by reloading and
 * re-applying against the newer state rather than overwriting it. Two
 * devices adding different events concurrently must end up with *both*,
 * not whichever wrote last.
 */
export async function mutateKeyring(
  session: Session,
  mutate: (entries: KeyringEntry[]) => KeyringEntry[] | Promise<KeyringEntry[]>,
  attempts = 3
): Promise<KeyringEntry[]> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const current = await loadKeyring(session);
    const entries = await mutate(current.entries);
    const envelope = encryptEnvelope({ ...current.unknown, entries }, session.encryptionKey, "keyring");
    const size = envelope.ciphertext.length;
    // One from an earlier version can be over the limit already. It must
    // still be possible to make that smaller, or to change it.
    if (size > KEYRING_LIMIT && size > current.size) throw new KeyringFullError();
    try {
      const body = await apiFetch(session, "/keyring", {
        method: "PUT",
        body: { envelope, expectedVersion: current.version },
      });
      cache = { token: session.token, keyring: { ...current, entries, version: body.version, size } };
      return entries;
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 409)) throw err;
      // Another device wrote first: loop, reload, and re-apply on top of it.
    }
  }
  throw new Error("Could not save your keyring after several attempts.");
}

/** Ids are the same whatever their letter case. */
function isSameId(a: unknown, b: string): boolean {
  return typeof a === "string" && a.toLowerCase() === b.toLowerCase();
}

/** Tells whether what an entry already holds still works. */
export interface EntryChecks {
  token: (token: string) => Promise<boolean>;
  key: (eventKey: string) => boolean;
}

/**
 * Adds an event. For one already held, what works is never replaced: the
 * new values fill in what is missing, and replace only what `checks` says
 * no longer works. Without `checks`, everything held is taken to work.
 * `tags` and `parent`, the item to put it under, are for one that is new
 * here, saved in the same write.
 */
export async function addKeyringEntry(
  session: Session,
  entry: Omit<KeyringEntry, "addedAt">,
  checks?: EntryChecks,
  tags?: TagChange,
  parent?: string
): Promise<void> {
  await mutateKeyring(session, async (entries) => {
    const existing = entries.find((e) => isEntryFor(e, entry.eventId));
    if (!existing) {
      const added = [...entries, { ...entry, addedAt: new Date().toISOString() }];
      const tagged = tags ? withItemTags(added, entry.eventId, tags) : added;
      if (parent === undefined) return tagged;
      try {
        return withNesting(tagged, { kind: "under", id: entry.eventId, parent });
      } catch {
        // Another device removed or moved that one. Without its entry, the
        // new item would be lost, so it is on its own then.
        return tagged;
      }
    }

    const merged = { ...existing };
    if (checks) {
      if (!checks.key(existing.eventKey)) merged.eventKey = entry.eventKey;
      if (!(await checks.token(existing.viewToken))) merged.viewToken = entry.viewToken;
    }
    if (entry.editToken) {
      const keep = existing.editToken && (!checks || (await checks.token(existing.editToken)));
      if (!keep) merged.editToken = entry.editToken;
    }
    return entries.map((e) => (e === existing ? merged : e));
  });
}

/**
 * Adds items that came along with `top`, each under the one it was under
 * there. One already held stays where this person has it, and is replaced
 * only if it is in `broken`: what they hold for it no longer works.
 *
 * `all` can have items that aren't in `usable`. What was under one of those
 * goes under the next one up, as does what would be too many levels deep.
 */
export async function addNestedEntries(
  session: Session,
  top: string,
  all: NestedItem[],
  usable: ReadonlySet<string>,
  broken: ReadonlySet<string>
): Promise<void> {
  const parentOf = new Map(all.map((item) => [item.eventId, item.parent]));
  /** What it was under, from the nearest up to `top`. */
  const above = (id: string) => {
    const ids = new Set<string>();
    for (let at = parentOf.get(id); at && at !== top && !ids.has(at); at = parentOf.get(at)) ids.add(at);
    return [...ids, top];
  };
  await mutateKeyring(session, (entries) => {
    let next = entries;
    for (const { eventId, viewToken, eventKey } of all) {
      if (!usable.has(eventId)) continue;
      if (next.some((e) => isEntryFor(e, eventId))) {
        if (broken.has(eventId)) next = next.map((e) => (isEntryFor(e, eventId) ? { ...e, viewToken, eventKey } : e));
        continue;
      }
      next = [...next, { eventId, viewToken, eventKey, addedAt: new Date().toISOString() }];
      const placed = placedIn(next);
      const tree = treeOf(placed);
      const held = new Set(placed.map((item) => item.id));
      const parent = above(eventId).find((id) => held.has(id) && nestingProblem(tree, eventId, id) === null);
      if (parent) next = withNesting(next, { kind: "under", id: eventId, parent });
    }
    return next;
  });
}

/** Whether an entry is for an event, in the form a batch read asks for. */
export function isPresentable(entry: KeyringEntry): boolean {
  if (!isForEvent(entry)) return false;
  const { eventId, viewToken } = entry;
  return (
    EventIdSchema.safeParse(eventId).success &&
    typeof viewToken === "string" &&
    viewToken.length > 0 &&
    viewToken.length <= MAX_CAPABILITY_TOKEN_LENGTH
  );
}

export async function removeKeyringEntry(session: Session, eventId: string): Promise<void> {
  await mutateKeyring(session, (entries) =>
    withNesting(entries, { kind: "gone", id: eventId }).filter((e) => !isEntryFor(e, eventId))
  );
}

/** Changes which item an event is under, and in what order. Worked out from
 * what is stored now, also when another device saves at that moment: so two
 * devices can't put items under each other. */
export async function changeNesting(session: Session, change: NestingChange): Promise<void> {
  await mutateKeyring(session, (entries) => {
    if (!entries.some((e) => isEntryFor(e, change.id))) throw new Error("This event is no longer on your schedule.");
    return withNesting(entries, change);
  });
}

/** A damaged entry may have no id. */
const idOf = (entry: KeyringEntry) =>
  isForEvent(entry) && typeof entry.eventId === "string" ? entry.eventId.toLowerCase() : undefined;

const placedIn = (entries: KeyringEntry[]): Placed[] =>
  entries.flatMap((entry) => {
    const id = idOf(entry);
    const details = id === undefined ? undefined : readDetails(entry.details);
    return id === undefined ? [] : [{ id, parent: details?.parent, place: details?.place }];
  });

function withNesting(entries: KeyringEntry[], change: NestingChange): KeyringEntry[] {
  const after = new Map(
    nestingAfter(placedIn(entries), { ...change, id: change.id.toLowerCase() }).map((item) => [item.id, item])
  );
  return entries.map((entry) => {
    const item = after.get(idOf(entry) ?? "");
    return item ? withChangedDetails(entry, (details) => ({ ...details, parent: item.parent, place: item.place })) : entry;
  });
}

/**
 * Changes how this person organises an event. `change` gets what is stored
 * now, and can be called again if another device saves at that moment, so it
 * must change only what the person changed.
 */
export async function changeItemDetails(
  session: Session,
  eventId: string,
  change: (details: ItemDetails) => ItemDetails
): Promise<void> {
  await mutateKeyring(session, (entries) => withDetails(entries, eventId, change));
}

function withDetails(
  entries: KeyringEntry[],
  eventId: string,
  change: (details: ItemDetails) => ItemDetails
): KeyringEntry[] {
  if (!entries.some((e) => isEntryFor(e, eventId))) throw new Error("This event is no longer on your schedule.");
  return entries.map((entry) => (isEntryFor(entry, eventId) ? withChangedDetails(entry, change) : entry));
}

function withChangedDetails(entry: KeyringEntry, change: (details: ItemDetails) => ItemDetails): KeyringEntry {
  const { details: stored, ...rest } = entry;
  const details = changedDetails(stored, change);
  return details === undefined ? rest : { ...rest, details };
}

export function tagsIn(keyring: Pick<Keyring, "entries">): TagDefinition[] {
  const entry = (keyring.entries as unknown[]).find(isTagsEntry);
  return entry ? readTags(entry.tags) : [...DEFAULT_TAGS];
}

/** Changes the person's tags. As with changeItemDetails, `change` may run
 * more than once. */
export async function changeTags(
  session: Session,
  change: (tags: TagDefinition[]) => TagDefinition[]
): Promise<void> {
  await mutateKeyring(session, (entries) => withChangedTags(entries, change));
}

function withChangedTags(entries: KeyringEntry[], change: (tags: TagDefinition[]) => TagDefinition[]): KeyringEntry[] {
  const existing = (entries as unknown[]).find(isTagsEntry);
  const before = existing ?? { itemKind: TAGS_KIND, eventId: TAGS_KIND, tags: DEFAULT_TAGS };
  const next = { ...before, tags: changedTags(before.tags, change) } as unknown as KeyringEntry;
  return existing ? entries.map((e) => ((e as unknown) === existing ? next : e)) : [...entries, next];
}

/** The item's tags changed, and the tags made that it needs. */
function withItemTags(entries: KeyringEntry[], eventId: string, change: TagChange): KeyringEntry[] {
  const next =
    change.create.length > 0 ? withChangedTags(entries, (tags) => withTags(tags, change.create)) : entries;
  return withDetails(next, eventId, (details) => withTagChange(details, change, tagsIn({ entries: next })));
}

/** Saves the tags of an item, and new ones along with it. */
export async function changeItemTags(session: Session, eventId: string, change: TagChange): Promise<void> {
  await mutateKeyring(session, (entries) => withItemTags(entries, eventId, change));
}

export async function addTag(session: Session, name: string): Promise<void> {
  await changeTags(session, (tags) => {
    const problem = nameProblem(name, tags);
    if (problem) throw new Error(problem);
    return withTags(tags, [name]);
  });
}

export async function renameTag(session: Session, id: string, name: string): Promise<void> {
  await changeTags(session, (tags) => {
    if (!tags.some((tag) => tag.id === id)) throw new Error("This tag was deleted on another device.");
    const problem = nameProblem(name, tags, id);
    if (problem) throw new Error(problem);
    return tags.map((tag) => (tag.id === id ? { ...tag, name: tidyName(name) } : tag));
  });
}

/** Deletes a tag, and takes it off every item. The items stay. */
export async function deleteTag(session: Session, id: string): Promise<void> {
  await mutateKeyring(session, (entries) =>
    withChangedTags(entries, (tags) => tags.filter((tag) => tag.id !== id)).map((entry) =>
      isForEvent(entry)
        ? withChangedDetails(entry, (details) =>
            details.tags?.includes(id) ? { ...details, tags: details.tags.filter((other) => other !== id) } : details
          )
        : entry
    )
  );
}

/** What it takes to read and change an item. */
export interface ItemAccess {
  eventId: string;
  viewToken: string;
  editToken: string;
  eventKey: string;
}

/** The entry that says where the check-off file is. As with the tags, the
 * entry's own id isn't an event's, so older versions leave it alone. */
const CHECKOFFS_KIND = "checkoffs";

function isCheckoffsEntry(entry: unknown): entry is HasItemKind & { file: unknown } {
  return typeof entry === "object" && entry !== null && (entry as HasItemKind).itemKind === CHECKOFFS_KIND;
}

export function checkoffPointerIn(keyring: Pick<Keyring, "entries">): ItemAccess | null {
  const file = (keyring.entries as unknown[]).find(isCheckoffsEntry)?.file as Partial<ItemAccess> | null | undefined;
  const usable =
    EventIdSchema.safeParse(file?.eventId).success &&
    CapabilityTokenSchema.safeParse(file?.viewToken).success &&
    CapabilityTokenSchema.safeParse(file?.editToken).success &&
    typeof file?.eventKey === "string";
  return usable ? (file as ItemAccess) : null;
}

/** Points to `file`, unless another device already points to one that isn't
 * `gone`. Returns the one that counts. */
export async function setCheckoffPointer(session: Session, file: ItemAccess, gone?: string): Promise<ItemAccess> {
  const entries = await mutateKeyring(session, (entries) => {
    const existing = (entries as unknown[]).find(isCheckoffsEntry);
    const current = checkoffPointerIn({ entries });
    if (current && current.eventId !== gone) return entries;
    const next = { itemKind: CHECKOFFS_KIND, eventId: CHECKOFFS_KIND, ...existing, file } as unknown as KeyringEntry;
    return existing ? entries.map((e) => ((e as unknown) === existing ? next : e)) : [...entries, next];
  });
  return checkoffPointerIn({ entries }) ?? file;
}

/** The entry that says which file items shared with someone go in, by the
 * public key of that person. */
const GROUPS_KIND = "groups";

function isGroupsEntry(entry: unknown): entry is HasItemKind & { files: unknown } {
  return typeof entry === "object" && entry !== null && (entry as HasItemKind).itemKind === GROUPS_KIND;
}
const groupsIn = (entries: readonly unknown[]): Record<string, unknown> => {
  const files = entries.find(isGroupsEntry)?.files;
  return typeof files === "object" && files !== null ? (files as Record<string, unknown>) : {};
};

/** The file for what is newly shared with this person. An item that was
 * shared with someone else first stays in the file it has. */
export function groupFileFor(keyring: Pick<Keyring, "entries">, person: string): CheckoffFile | null {
  return CheckoffFileSchema.safeParse(groupsIn(keyring.entries)[person]).data ?? null;
}

/** Whether new items can go in this file. */
export const isGroupFile = ({ entries }: Pick<Keyring, "entries">, { eventId }: CheckoffFile): boolean =>
  Object.keys(groupsIn(entries)).some((person) => groupFileFor({ entries }, person)?.eventId === eventId);

/** As with setCheckoffPointer, one from another device counts, unless it is
 * the one that `gone` names: it is full, or no longer usable. */
export async function setGroupFile(
  session: Session,
  person: string,
  file: CheckoffFile,
  gone?: string
): Promise<CheckoffFile> {
  const entries = await mutateKeyring(session, (entries) => {
    const current = groupFileFor({ entries }, person);
    if (current && current.eventId !== gone) return entries;
    const existing = (entries as unknown[]).find(isGroupsEntry);
    const files = { ...groupsIn(entries), [person]: file };
    const next = { itemKind: GROUPS_KIND, eventId: GROUPS_KIND, ...existing, files } as unknown as KeyringEntry;
    return existing ? entries.map((e) => ((e as unknown) === existing ? next : e)) : [...entries, next];
  });
  return groupFileFor({ entries }, person) ?? file;
}

/** The entry that says since when what isn't done stays on the list. */
const CARRY_KIND = "carry";

function isCarryEntry(entry: unknown): entry is HasItemKind & { from: unknown } {
  return typeof entry === "object" && entry !== null && (entry as HasItemKind).itemKind === CARRY_KIND;
}

export function readCarryFrom(value: unknown): Date | null {
  const time = typeof value === "string" ? new Date(value) : null;
  return time && !Number.isNaN(time.getTime()) ? time : null;
}

/** Since when things this account hasn't done are carried along: `start`,
 * unless it was set before. What was there before the app could check things
 * off would all count as missed otherwise. */
export async function carryingFrom(session: Session, start: Date): Promise<Date> {
  const read = (entries: readonly unknown[]) => readCarryFrom(entries.find(isCarryEntry)?.from);
  const known = read((await knownKeyring(session)).entries);
  if (known) return known;
  const entries = await mutateKeyring(session, (entries) => {
    const existing = (entries as unknown[]).find(isCarryEntry);
    if (read(entries)) return entries;
    const next = { itemKind: CARRY_KIND, eventId: CARRY_KIND, ...existing, from: start.toISOString() } as unknown as KeyringEntry;
    return existing ? entries.map((e) => ((e as unknown) === existing ? next : e)) : [...entries, next];
  });
  return read(entries) ?? start;
}

export function newEventKey(): string {
  return generateSymmetricKey();
}
