import { useCallback, useEffect, useRef, useState } from "react";
import { changeEntries } from "../lib/events.js";
import { SessionEndedError } from "../lib/http.js";
import { typedIn, type EntryChange } from "../lib/lists.js";
import { ChangedElsewhereError } from "../lib/mergeChanges.js";
import type { Session } from "../lib/session.js";
import type { EventsState } from "./useEvents.js";

export interface ListProblem {
  text: string;
  /** Whether something still has to be saved, and can be tried again. */
  waiting: boolean;
  /** The list's name. It may be gone from the schedule by now. */
  name: string;
  /** What the person typed that is lost, because the list is gone. */
  lost: string[];
}

export interface ListsState {
  /** What was done to a list and isn't read back yet, by the list's id. */
  pending: ReadonlyMap<string, EntryChange[]>;
  problems: ReadonlyMap<string, ListProblem>;
  /** Counts at once, and is saved in the background. */
  change: (list: { id: string; name: string }, change: EntryChange) => void;
  /** Tries again to save what is waiting. */
  save: (listId: string) => void;
  /** Gives up what is waiting, and the message about it. */
  discard: (listId: string) => void;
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
export function useLists(session: Session, { refresh, showSaved }: Pick<EventsState, "refresh" | "showSaved">): ListsState {
  const [pending, setPending] = useState<ReadonlyMap<string, EntryChange[]>>(new Map());
  const [problems, setProblems] = useState<ReadonlyMap<string, ListProblem>>(new Map());
  const pendingRef = useRef(pending);
  const savingRef = useRef(new Set<string>());
  const namesRef = useRef(new Map<string, string>());

  const keep = useCallback((listId: string, changes: EntryChange[]) => {
    const next = without(pendingRef.current, listId);
    if (changes.length > 0) next.set(listId, changes);
    pendingRef.current = next;
    setPending(next);
  }, []);
  /** With `lost`, also what was lost before and is still shown. */
  const report = useCallback((listId: string, problem: Omit<ListProblem, "name"> | null) => {
    setProblems((before) => {
      const next = without(before, listId);
      if (problem) {
        const lost = [...(before.get(listId)?.lost ?? []), ...problem.lost];
        next.set(listId, { ...problem, name: namesRef.current.get(listId) ?? "", lost });
      }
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
          const { entries, problems: refused } = await changeEntries(session, listId, batch);
          showSaved(listId, { entries });
          await refresh();
          keep(listId, (pendingRef.current.get(listId) ?? []).slice(batch.length));
          report(listId, refused.length > 0 ? { text: refused.join(" "), waiting: false, lost: [] } : null);
        }
      } catch (err) {
        const gone = err instanceof ChangedElsewhereError;
        const lost = gone ? typedIn(pendingRef.current.get(listId) ?? []) : [];
        if (gone) keep(listId, []);
        const why = err instanceof Error ? err.message : String(err);
        const text = gone
          ? "This list was deleted or can’t be read any more, so your last changes weren’t saved."
          : err instanceof SessionEndedError
            ? why
            : `Your last changes aren’t saved yet: ${why}`;
        report(listId, { text, waiting: !gone, lost });
        if (gone) await refresh();
      } finally {
        savingRef.current.delete(listId);
      }
    },
    [session, refresh, showSaved, keep, report]
  );

  const change = useCallback(
    ({ id, name }: { id: string; name: string }, what: EntryChange) => {
      namesRef.current.set(id, name);
      keep(id, [...(pendingRef.current.get(id) ?? []), what]);
      void save(id);
    },
    [keep, save]
  );

  const discard = useCallback(
    (listId: string) => {
      keep(listId, []);
      report(listId, null);
    },
    [keep, report]
  );

  // They would be lost with the page.
  const isWaiting = pending.size > 0;
  useEffect(() => {
    if (!isWaiting) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [isWaiting]);

  return { pending, problems, change, save: (listId) => void save(listId), discard };
}
