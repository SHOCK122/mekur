import { useCallback, useEffect, useRef, useState } from "react";
import { itemKey, type Checkoffs } from "../lib/checkoffs.js";
import { ApiError } from "../lib/http.js";
import type { Session } from "../lib/session.js";
import { applyChanges, archivesFor } from "../lib/stateFile.js";
import {
  addChange,
  isCheckoffKey,
  knownCheckoffs,
  readOlder,
  syncCheckoffs,
  usesCheckoffs,
  waitingChanges,
} from "../lib/stateFileSync.js";

export interface CheckoffsState {
  checkoffs: Checkoffs;
  /** Why check-offs can't be read or saved. Not set for being offline: they
   * are kept on this device then, and saved later. */
  problem: string | null;
  /** Checks an item off, or undoes that. It counts at once, and is saved in
   * the background. Returns why it couldn't, or null. */
  setDone: (eventId: string, done: boolean) => string | null;
  /** The same for entries of a list. */
  setTicked: (listId: string, entryIds: string[], ticked: boolean) => string | null;
}

/** Whether it only failed for now. */
const isPassing = (err: unknown) => err instanceof ApiError || err instanceof TypeError;

/**
 * This account's check-offs. They are read once the events are there
 * (`ready`), and what is waiting on this device is saved then, after each
 * change and when the network is back.
 */
export function useCheckoffs(session: Session, ready: boolean): CheckoffsState {
  const [checkoffs, setCheckoffs] = useState<Checkoffs>(() => ({ file: knownCheckoffs(session), older: [] }));
  const [problem, setProblem] = useState<string | null>(null);
  const latestRef = useRef(checkoffs);
  const openRef = useRef(true);

  const show = useCallback((next: Partial<Checkoffs>) => {
    if (!openRef.current) return;
    latestRef.current = { ...latestRef.current, ...next };
    setCheckoffs(latestRef.current);
  }, []);

  const sync = useCallback(async () => {
    try {
      // Nobody gets a file before checking something off.
      if (!(await usesCheckoffs(session))) return;
      const { file } = await syncCheckoffs(session);
      // What was checked off meanwhile.
      applyChanges(file, waitingChanges(session));
      show({ file });
      show({ older: await readOlder(session, archivesFor(file, "")) });
      if (openRef.current) setProblem(null);
    } catch (err) {
      // They keep waiting, and signing out says so.
      if (openRef.current && !isPassing(err)) setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [session, show]);

  useEffect(() => {
    openRef.current = true;
    const online = () => void sync();
    // Another tab changed or saved something.
    const stored = (e: StorageEvent) => {
      if (e.key && isCheckoffKey(session.userId, e.key)) show({ file: knownCheckoffs(session) });
    };
    window.addEventListener("online", online);
    window.addEventListener("storage", stored);
    return () => {
      openRef.current = false;
      window.removeEventListener("online", online);
      window.removeEventListener("storage", stored);
    };
  }, [session, show, sync]);

  useEffect(() => {
    if (ready) void sync();
  }, [ready, sync]);

  /** `occurrences` is [""] for an item as a whole. */
  const set = useCallback(
    (eventId: string, occurrences: string[], done: boolean) => {
      const { file } = latestRef.current;
      let failure: string | null = null;
      try {
        for (const occurrence of occurrences) {
          const what = { item: itemKey(eventId), occurrence, state: done ? "done" : "none" } as const;
          applyChanges(file, [addChange(session, file, what)]);
        }
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      show({ file });
      void sync();
      return failure;
    },
    [session, show, sync]
  );
  const setDone = useCallback((eventId: string, done: boolean) => set(eventId, [""], done), [set]);

  return { checkoffs, problem, setDone, setTicked: set };
}
