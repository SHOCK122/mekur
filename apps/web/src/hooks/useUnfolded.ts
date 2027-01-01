import { useMemo, useState } from "react";
import { loadIds, saveIds } from "../lib/deviceIds.js";

/** The items whose sub-items are shown. They are folded away unless this
 * person unfolds them, which is remembered on this device. */
export function useUnfolded(userId: string) {
  const key = `schedule-app:unfolded:${userId}`;
  const [ids, setIds] = useState(() => loadIds(key));
  /** To show something in them, until the page is opened again. */
  const [forNow, setForNow] = useState<readonly string[]>([]);
  const unfolded = useMemo(() => new Set([...ids, ...forNow]), [ids, forNow]);

  function fold(changed: readonly string[], away: boolean) {
    const next = [...ids.filter((id) => !changed.includes(id)), ...(away ? [] : changed)];
    setIds(next);
    setForNow(forNow.filter((id) => !changed.includes(id)));
    saveIds(key, next);
  }
  const unfoldForNow = (shown: readonly string[]) => setForNow((before) => [...new Set([...before, ...shown])]);
  return { unfolded, fold, unfoldForNow };
}
