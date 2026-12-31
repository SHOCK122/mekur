import { EventIdSchema } from "@schedule-app/shared";

/**
 * How one person organises their items. It stays in their encrypted keyring
 * and is never part of an item's content, an invitation or a code, so the
 * people they share with don't see it. Someone can choose to share the names
 * of an item's tags, or the items under it: those are then copied from here.
 *
 * What is stored is checked here when it is read. A part that can't be used
 * is left out, but stays stored: a newer version may know what it means.
 */
export interface ItemDetails {
  /** Ids of the item's tags. A tag may be gone: another device can delete
   * it while this item gets it. */
  tags?: string[];
  /** Id of the item this one is under. That may be gone too, and two devices
   * can together put items under each other. */
  parent?: string;
  /** Where it is among the items there, lowest first. */
  place?: number;
}

export interface TagDefinition {
  id: string;
  name: string;
}

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The details that can be used, or undefined when there are none. */
export function readDetails(stored: unknown): ItemDetails | undefined {
  if (!isObject(stored)) return undefined;
  const details: ItemDetails = {};
  const tags = [...new Set(list(stored.tags).filter(isText))];
  if (tags.length > 0) details.tags = tags;
  if (EventIdSchema.safeParse(stored.parent).success) details.parent = (stored.parent as string).toLowerCase();
  if (Number.isFinite(stored.place)) details.place = stored.place as number;
  return Object.keys(details).length > 0 ? details : undefined;
}

/** What to store after `change`: the parts it changed, and the rest as it
 * was. Undefined when nothing is left. */
export function changedDetails(stored: unknown, change: (details: ItemDetails) => ItemDetails): unknown {
  const before = readDetails(stored) ?? {};
  const after = change(before);
  if (same(before, after)) return stored;
  const next: Fields = isObject(stored) ? { ...stored } : {};
  if (!same(before.tags, after.tags)) {
    const kept = isObject(stored) ? list(stored.tags).filter((tag) => !isText(tag)) : [];
    next.tags = [...(after.tags ?? []), ...kept];
    if ((next.tags as unknown[]).length === 0) delete next.tags;
  }
  for (const field of ["parent", "place"] as const) {
    if (before[field] === after[field]) continue;
    if (after[field] === undefined) delete next[field];
    else next[field] = after[field];
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

const isTag = (value: unknown): value is TagDefinition => isObject(value) && isText(value.id) && isText(value.name);

/** The tags that can be used. Of two with the same id, the first counts. */
export function readTags(stored: unknown): TagDefinition[] {
  const tags = new Map<string, TagDefinition>();
  for (const tag of list(stored)) if (isTag(tag) && !tags.has(tag.id)) tags.set(tag.id, { id: tag.id, name: tag.name });
  return [...tags.values()];
}

/** What to store after `change`. Fields and tags that this version can't
 * read stay. */
export function changedTags(stored: unknown, change: (tags: TagDefinition[]) => TagDefinition[]): unknown[] {
  const before = new Map(list(stored).filter(isTag).reverse().map((tag) => [tag.id, tag]));
  return [
    ...change(readTags(stored)).map((tag) => ({ ...before.get(tag.id), ...tag })),
    ...list(stored).filter((tag) => !isTag(tag)),
  ];
}
