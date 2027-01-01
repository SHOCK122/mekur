import { useEffect, useState } from "react";
import { EVENT_CACHE_PREFIX } from "../lib/eventCache.js";
import { carryingFrom, readCarryFrom } from "../lib/keyring.js";
import { loadSession, type Session } from "../lib/session.js";

/** Under the cache's prefix, so that it goes when signing out. */
const cacheKey = (userId: string) => `${EVENT_CACHE_PREFIX}${userId}:carry`;

/**
 * Since when this account's undone things stay on the list. The first device
 * that has something to show sets it, to the start of its day (`today`). Null
 * until it is known: offline, that is what this device last read.
 *
 * Only asked for once the check-offs were read (`ready`). Otherwise, on a
 * new device, all that was ever done would look missed for a moment.
 */
export function useCarryFrom(session: Session, ready: boolean, today: Date): Date | null {
  const { userId } = session;
  const [from, setFrom] = useState(() => {
    try {
      return readCarryFrom(localStorage.getItem(cacheKey(userId)));
    } catch {
      return null;
    }
  });
  const known = from !== null;
  useEffect(() => {
    if (!ready || known) return;
    let open = true;
    carryingFrom(session, today).then(
      (date) => {
        if (open) setFrom(date);
        if (loadSession()?.userId !== userId) return;
        try {
          localStorage.setItem(cacheKey(userId), date.toISOString());
        } catch {
          // It is read again next time.
        }
      },
      // Asked again when the page is opened next, or the day changes.
      () => {}
    );
    return () => {
      open = false;
    };
  }, [session, userId, ready, known, today]);
  return from;
}
