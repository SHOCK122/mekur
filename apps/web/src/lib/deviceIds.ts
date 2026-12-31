/** Lists of ids that are kept on this device only. They say nothing about
 * what they stand for. */

/** Everything under it is removed when signing out. */
export const EVENT_CACHE_PREFIX = "schedule-app:event-cache:";

export function loadIds(key: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function saveIds(key: string, ids: readonly string[]): void {
  try {
    if (ids.length > 0) localStorage.setItem(key, JSON.stringify(ids));
    else localStorage.removeItem(key);
  } catch {
    // Without storage it lasts until the page is closed.
  }
}
