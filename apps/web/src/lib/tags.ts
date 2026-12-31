import type { DecryptedEvent } from "./events.js";
import { EVENT_CACHE_PREFIX, loadIds, saveIds } from "./deviceIds.js";
import type { ItemDetails, TagDefinition } from "./itemDetails.js";

/**
 * A person's own tags: which there are, and which an item has. How they are
 * stored is in keyring.ts.
 */

/** What someone has who never changed their tags. Not stored until they do;
 * from then on the stored list is all there is, so a default that was
 * deleted stays gone. The ids are fixed, as items refer to them. */
export const DEFAULT_TAGS: readonly TagDefinition[] = [
  { id: "default-work", name: "work" },
  { id: "default-life", name: "life" },
  { id: "default-birthdays", name: "birthdays" },
];

export const MAX_TAG_NAME = 40;

/** A name as it is stored: without spaces around it, and single ones in it. */
export function tidyName(name: string): string {
  return name.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** The same for names that people would take for the same one. */
const compared = (name: string) => tidyName(name).normalize("NFKC").toLowerCase();

export function tagNamed(tags: readonly TagDefinition[], name: string): TagDefinition | undefined {
  return tags.find((tag) => compared(tag.name) === compared(name));
}

/** Why a tag can't be called this, or null. */
function wordingProblem(name: string): string | null {
  // Something that can be seen, not only invisible characters.
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(name)) return "Give the tag a name.";
  if ([...tidyName(name)].length > MAX_TAG_NAME) return `A tag’s name can have at most ${MAX_TAG_NAME} characters.`;
  return null;
}

export const isTagName = (value: unknown): value is string =>
  typeof value === "string" && wordingProblem(value) === null;

/** The same, where it has to be a name that no other tag has. */
export function nameProblem(name: string, tags: readonly TagDefinition[], own?: string): string | null {
  const other = tagNamed(tags.filter((tag) => tag.id !== own), name);
  return wordingProblem(name) ?? (other ? `You already have a tag called “${other.name}”.` : null);
}

function newTag(name: string): TagDefinition {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return { id: Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join(""), name: tidyName(name) };
}

/** `tags` with these too. One that is there by now, also in other capitals,
 * isn't made again. */
export function withTags(tags: TagDefinition[], names: string[]): TagDefinition[] {
  return names.reduce((all, name) => (tagNamed(all, name) ? all : [...all, newTag(name)]), tags);
}

/** What someone changed about the tags of one item. */
export interface TagChange {
  /** Ids of tags. */
  add: string[];
  remove: string[];
  /** Names of tags to make and add. */
  create: string[];
}

/** The details of an item after `change`. `tags` are those there are now,
 * the new ones included: another device may have deleted some. */
export function withTagChange(details: ItemDetails, change: TagChange, tags: TagDefinition[]): ItemDetails {
  const ids = [
    ...change.add.filter((id) => tags.some((tag) => tag.id === id)),
    ...change.create.flatMap((name) => tagNamed(tags, name)?.id ?? []),
  ];
  const kept = (details.tags ?? []).filter((id) => !change.remove.includes(id));
  return { ...details, tags: [...new Set([...kept, ...ids])] };
}

/** What is chosen in a form so far. */
export interface TagDraft {
  /** Ids of tags. */
  chosen: string[];
  /** Names of tags that are made when the form is saved. */
  created: string[];
  /** In the field for a new one, not added yet. */
  typed: string;
}

export const NO_TAGS: TagDraft = { chosen: [], created: [], typed: "" };

/** The same choice, once tags it was to make are there: they are chosen now. */
export function settled(draft: TagDraft, tags: readonly TagDefinition[]): TagDraft {
  const made = draft.created.flatMap((name) => tagNamed(tags, name)?.id ?? []);
  if (made.length === 0) return draft;
  return {
    ...draft,
    chosen: [...new Set([...draft.chosen, ...made])],
    created: draft.created.filter((name) => !tagNamed(tags, name)),
  };
}

/** The names of what is chosen, and of what is typed: that is saved too. */
export function draftNames(draft: TagDraft, tags: readonly TagDefinition[]): string[] {
  const { chosen, created, typed } = settled(draft, tags);
  const names = [...tags.filter((tag) => chosen.includes(tag.id)).map((tag) => tag.name), ...created];
  const last = tidyName(typed);
  return last && !names.some((name) => compared(name) === compared(last)) ? [...names, last] : names;
}

/** These names, and the shared ones that aren't among them. */
export const allNames = (names: string[], shared: string[]) => [
  ...names,
  ...shared.filter((name) => !names.some((other) => compared(other) === compared(name))),
];

/** Adds what is typed: a new tag, or one there is already. */
export function addTyped(
  draft: TagDraft,
  tags: readonly TagDefinition[]
): { draft: TagDraft; added: string } | { problem: string } {
  const problem = wordingProblem(draft.typed);
  if (problem) return { problem };
  const existing = tagNamed(tags, draft.typed);
  const name = existing?.name ?? tidyName(draft.typed);
  const next = { ...draft, typed: "" };
  if (existing) next.chosen = [...new Set([...draft.chosen, existing.id])];
  else if (!draft.created.some((other) => compared(other) === compared(name))) next.created = [...draft.created, name];
  return { draft: next, added: name };
}

/** What to save, or null when nothing changed since `saved`, the choice that
 * was saved last. `draft` is then what will have been. A name that was typed but not
 * added counts: whoever saves then meant it to. */
export function draftChange(
  draft: TagDraft,
  tags: readonly TagDefinition[],
  saved: TagDraft = NO_TAGS
): { change: TagChange | null; draft: TagDraft } | { problem: string } {
  const current = settled(draft, tags);
  const before = settled(saved, tags).chosen;
  const result = draft.typed.trim() ? addTyped(current, tags) : { draft: current };
  if ("problem" in result) return result;
  const { chosen, created } = result.draft;
  const change = {
    add: chosen.filter((id) => !before.includes(id)),
    remove: before.filter((id) => !chosen.includes(id)),
    create: created,
  };
  const changed = change.add.length + change.remove.length + change.create.length > 0;
  return { change: changed ? change : null, draft: result.draft };
}

/** An id for a shared tag that isn't one of the person's own. It is made of
 * the name, so that it is the same on every item. */
const SHARED_ID = "shared:";

export interface AllTags {
  /** The person's own, then shared ones that they don't have themselves. */
  tags: TagDefinition[];
  /** The ids of each item's tags, its own and shared. */
  of: ReadonlyMap<string, string[]>;
}

/** The person's own tags and the shared ones of their items. A shared tag
 * with the name of one of their own is that tag. */
export function withSharedTags(
  own: TagDefinition[],
  events: readonly Pick<DecryptedEvent, "id" | "tags" | "privateDetails">[]
): AllTags {
  const byName = new Map<string, TagDefinition>();
  for (const tag of own) if (!byName.has(compared(tag.name))) byName.set(compared(tag.name), tag);
  const others: TagDefinition[] = [];
  const of = new Map<string, string[]>();
  for (const { id, tags = [], privateDetails } of events) {
    const shared = tags.map((name) => {
      const key = compared(name);
      let tag = byName.get(key);
      if (!tag) {
        tag = { id: SHARED_ID + key, name: tidyName(name) };
        byName.set(key, tag);
        others.push(tag);
      }
      return tag.id;
    });
    of.set(id, [...new Set([...(privateDetails?.tags ?? []), ...shared])]);
  }
  others.sort((a, b) => a.name.localeCompare(b.name));
  return { tags: others.length > 0 ? [...own, ...others] : own, of };
}

/** The names of an item's own tags that it doesn't share. */
export function unsharedNames(
  event: Pick<DecryptedEvent, "tags" | "privateDetails">,
  own: readonly TagDefinition[]
): string[] {
  const shared = new Set((event.tags ?? []).map(compared));
  return own
    .filter((tag) => event.privateDetails?.tags?.includes(tag.id) && !shared.has(compared(tag.name)))
    .map((tag) => tidyName(tag.name));
}

/** Stands for having no tag, among the ids of hidden tags. */
export const NO_TAG = "no-tag";

/** The tags that are hidden now, of those that were. If one of them was
 * deleted, here or on another device, its items may have no tag any more.
 * They would stay hidden along with the others that have none, so those are
 * shown again. Without any tags nothing is hidden, as there is nothing to
 * choose by. */
export function currentlyHidden(stored: readonly string[], tags: readonly TagDefinition[]): Set<string> {
  if (tags.length === 0) return new Set();
  const there = stored.filter((id) => id === NO_TAG || tags.some((tag) => tag.id === id));
  return new Set(there.length < stored.length ? there.filter((id) => id !== NO_TAG) : there);
}

/** What an item is shown by: its tags, or that it has none. */
function shownBy(itemTags: readonly string[] | undefined, tags: readonly TagDefinition[]): string[] {
  const known = (itemTags ?? []).filter((id) => tags.some((tag) => tag.id === id));
  return known.length > 0 ? known : [NO_TAG];
}

/** An item is shown while any of its tags is. */
export function isHidden(
  itemTags: readonly string[] | undefined,
  hidden: ReadonlySet<string>,
  tags: readonly TagDefinition[]
): boolean {
  return hidden.size > 0 && shownBy(itemTags, tags).every((id) => hidden.has(id));
}

/** What stays hidden when an item with these tags has to be seen. */
export function hiddenWithout(
  itemTags: readonly string[] | undefined,
  hidden: ReadonlySet<string>,
  tags: readonly TagDefinition[]
): string[] {
  const show = shownBy(itemTags, tags);
  return [...hidden].filter((id) => !show.includes(id));
}

// On this device only.
const hiddenKey = (userId: string) => `schedule-app:hidden-tags:${userId}`;
/** The ids of shared tags have their names in them, so these are removed
 * when signing out, like the names of the person's own tags. */
const hiddenSharedKey = (userId: string) => `${EVENT_CACHE_PREFIX}${userId}:hidden-tags`;
export const loadHiddenTags = (userId: string) => [...loadIds(hiddenKey(userId)), ...loadIds(hiddenSharedKey(userId))];
export function saveHiddenTags(userId: string, hidden: readonly string[]): void {
  const isShared = (id: string) => id.startsWith(SHARED_ID);
  saveIds(hiddenKey(userId), hidden.filter((id) => !isShared(id)));
  saveIds(hiddenSharedKey(userId), hidden.filter(isShared));
}
