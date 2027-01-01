import { useMemo, useState } from "react";
import { loadIds, saveIds } from "../lib/deviceIds.js";

/** The items whose sub-items this person folded away on this device. */
export function useFolded(userId: string) {
  const key = `schedule-app:folded:${userId}`;
  const [ids, setIds] = useState(() => loadIds(key));
  const folded = useMemo(() => new Set(ids), [ids]);

  function fold(changed: readonly string[], away: boolean) {
    const next = [...ids.filter((id) => !changed.includes(id)), ...(away ? changed : [])];
    setIds(next);
    saveIds(key, next);
  }
  return { folded, fold };
}
