import { useMemo, useState } from "react";
import type { TagDefinition } from "../lib/itemDetails.js";
import { currentlyHidden, loadHiddenTags, saveHiddenTags } from "../lib/tags.js";

/** Which tags this person hides on this device, and changing that. */
export function useHiddenTags(userId: string, tags: readonly TagDefinition[]) {
  const [stored, setStored] = useState(() => loadHiddenTags(userId));
  const hidden = useMemo(() => currentlyHidden(stored, tags), [stored, tags]);

  function setHidden(ids: Iterable<string>) {
    const next = [...ids];
    setStored(next);
    saveHiddenTags(userId, next);
  }
  return { hidden, setHidden };
}
