import { useCallback, useEffect, useRef, useState } from "react";
import { changeEntries } from "../lib/events.js";
import { SessionEndedError } from "../lib/http.js";
import type { EntryChange } from "../lib/lists.js";
import { ChangedElsewhereError } from "../lib/mergeChanges.js";
import type { Session } from "../lib/session.js";

export interface ListProblem {
  text: string;
  /** Whether something still has to be saved, and can be tried again. */
  waiting: boolean;
}

export interface ListsState {
  /** What was done to a list and isn't read back yet, by the list's id. */
  pending: ReadonlyMap<string, EntryChange[]>;
  problems: ReadonlyMap<string, ListProblem>;
  /** Counts at once, and is saved in the background. */
  change: (listId: string, change: EntryChange) => void;
  /** Tries again to save what is waiting. */
  save: (listId: string) => void;
}

function without<T>(map: ReadonlyMap<string, T>, id: string): Map<string, T> {
  const next = new Map(map);
  next.delete(id);
  return next;
}

/**
 * Changes to the entries of lists. They are shown at once, so that many can
 * be added one after another. What is waiting is saved together, one save at
 * a time for each list. If that fails it stays shown, and waits.
 */
export function useLists(session: Session, refresh: () => Promise<void>): ListsState {
  const [pending, setPending] = useState<ReadonlyMap<string, EntryChange[]>>(new Map());
  const [problems, setProblems] = useState<ReadonlyMap<string, ListProblem>>(new Map());
  const pendingRef = useRef(pending);
  const savingRef = useRef(new Set<string>());

  const keep = useCallback((listId: string, changes: EntryChange[]) => {
    const next = without(pendingRef.current, listId);
    if (changes.length > 0) next.set(listId, changes);
    pendingRef.current = next;
    setPending(next);
  }, []);
  const report = useCallback((listId: string, problem: ListProblem | null) => {
    setProblems((before) => {
      const next = without(before, listId);
      if (problem) next.set(listId, problem);
      return next;
    });
  }, []);

  const save = useCallback(
    async (listId: string) => {
      if (savingRef.current.has(listId)) return;
      savingRef.current.add(listId);
      try {
        for (;;) {
          const batch = pendingRef.current.get(listId) ?? [];
          if (batch.length === 0) return;
          const refused = await changeEntries(session, listId, batch);
          // Read back first: until then this is all that shows them.
          await refresh();
          keep(listId, (pendingRef.current.get(listId) ?? []).slice(batch.length));
          report(listId, refused.length > 0 ? { text: refused.join(" "), waiting: false } : null);
        }
      } catch (err) {
        const gone = err instanceof ChangedElsewhereError;
        if (gone) {
          keep(listId, []);
          await refresh();
        }
        const why = err instanceof Error ? err.message : String(err);
        const text = gone || err instanceof SessionEndedError ? why : `Your last changes aren’t saved yet: ${why}`;
        report(listId, { text, waiting: !gone });
      } finally {
        savingRef.current.delete(listId);
      }
    },
    [session, refresh, keep, report]
  );

  const change = useCallback(
    (listId: string, what: EntryChange) => {
      keep(listId, [...(pendingRef.current.get(listId) ?? []), what]);
      void save(listId);
    },
    [keep, save]
  );

  // They would be lost with the page.
  const isWaiting = pending.size > 0;
  useEffect(() => {
    if (!isWaiting) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [isWaiting]);

  return { pending, problems, change, save: (listId) => void save(listId) };
}
