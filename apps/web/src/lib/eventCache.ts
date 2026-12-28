import { readEventContent } from "./eventContent.js";
import { toContent, type DecryptedEvent } from "./events.js";
import { readDetails, readTags, type TagDefinition } from "./itemDetails.js";
import { loadSession } from "./session.js";

/** Everything under it is removed when signing out. */
export const EVENT_CACHE_PREFIX = "schedule-app:event-cache:";

function cacheKey(userId: string): string {
  return EVENT_CACHE_PREFIX + userId;
}

/** With the same prefix, so that it is removed along with the events, also
 * by a tab that still runs an older version. */
function tagsKey(userId: string): string {
  return `${cacheKey(userId)}:tags`;
}

/** Content is cached as it is stored, and checked again when read. */
function toCached(event: DecryptedEvent) {
  const { id, updatedAt, canEdit, privateDetails } = event;
  return { ...toContent(event), id, updatedAt, canEdit, privateDetails };
}

function fromCached(raw: Partial<DecryptedEvent> | null): DecryptedEvent[] {
  const content = readEventContent(raw);
  if (!content || typeof raw?.id !== "string") return [];
  const { id, updatedAt, canEdit } = raw;
  return [{ ...content, id, updatedAt, canEdit: canEdit === true, privateDetails: readDetails(raw.privateDetails) }];
}

/**
 * Keeps the events and the person's tags on this device, readable without a password, so they can
 * be shown offline. Only while this account is signed in here: a refresh
 * that ends after signing out, here or in another tab, stores nothing.
 */
export function saveEventCache(userId: string, events: DecryptedEvent[], tags: TagDefinition[] = []): void {
  if (loadSession()?.userId !== userId) return;
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify(events.map(toCached)));
    localStorage.setItem(tagsKey(userId), JSON.stringify(tags));
  } catch {
    // Storage can fail (quota, private browsing, etc.) -- caching is a nice-to-have,
    // never something that should break the app if it doesn't work.
  }
}

/** Removes the events and tags of every account from this device. */
export function clearEventCaches(): void {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) if (key?.startsWith(EVENT_CACHE_PREFIX)) localStorage.removeItem(key);
  } catch {
    // Without storage there is nothing to remove.
  }
}

export function loadEventCache(userId: string): DecryptedEvent[] | null {
  try {
    const raw = localStorage.getItem(cacheKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.flatMap(fromCached) : null;
  } catch {
    return null;
  }
}

export function loadTagCache(userId: string): TagDefinition[] {
  try {
    return readTags(JSON.parse(localStorage.getItem(tagsKey(userId)) ?? "[]"));
  } catch {
    return [];
  }
}
