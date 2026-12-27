import { readEventContent } from "./eventContent.js";
import { toContent, type DecryptedEvent } from "./events.js";

function cacheKey(userId: string): string {
  return `schedule-app:event-cache:${userId}`;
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

export function saveEventCache(userId: string, events: DecryptedEvent[]): void {
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify(events.map(toCached)));
  } catch {
    // Storage can fail (quota, private browsing, etc.) -- caching is a nice-to-have,
    // never something that should break the app if it doesn't work.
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
