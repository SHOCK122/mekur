import { readEventContent } from "./eventContent.js";
import { toContent, type DecryptedEvent } from "./events.js";
import { loadSession } from "./session.js";

const KEY_PREFIX = "schedule-app:event-cache:";

function cacheKey(userId: string): string {
  return KEY_PREFIX + userId;
}

/** Content is cached as it is stored, and checked again when read. */
function toCached(event: DecryptedEvent) {
  const { id, updatedAt, canEdit } = event;
  return { ...toContent(event), id, updatedAt, canEdit };
}

function fromCached(raw: Partial<DecryptedEvent> | null): DecryptedEvent[] {
  const content = readEventContent(raw);
  if (!content || typeof raw?.id !== "string") return [];
  return [{ ...content, id: raw.id, updatedAt: raw.updatedAt, canEdit: raw.canEdit === true }];
}

/**
 * Keeps the events on this device, readable without a password, so they can
 * be shown offline. Only while this account is signed in here: a refresh
 * that ends after signing out, here or in another tab, stores nothing.
 */
export function saveEventCache(userId: string, events: DecryptedEvent[]): void {
  if (loadSession()?.userId !== userId) return;
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify(events.map(toCached)));
  } catch {
    // Storage can fail (quota, private browsing, etc.) -- caching is a nice-to-have,
    // never something that should break the app if it doesn't work.
  }
}

/** Removes the events of every account from this device. */
export function clearEventCaches(): void {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) if (key?.startsWith(KEY_PREFIX)) localStorage.removeItem(key);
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
