import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { itemKey, lookups, stateOf, type Checkable, type Checkoffs, type DoneLookup } from "../lib/checkoffs.js";
import { ApiError } from "../lib/http.js";
import type { Session } from "../lib/session.js";
import { applyChanges, archivesFor, type Archive, type CheckState } from "../lib/stateFile.js";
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
  /** As last read. For what is done, ask the two below. */
  checkoffs: Checkoffs;
  /** Whether an item, or an occurrence of it, is done. */
  isDone: DoneLookup;
  /** Whether it is done or dismissed. */
  isSettled: DoneLookup;
  stateOf: (what: Checkable) => CheckState;
  /** Whether they were read from the server since the page was opened. Until
   * then, what is done may not look it. */
  read: boolean;
  /** Why check-offs can't be read or saved. Not set for being offline: they
   * are kept on this device then, and saved later. */
  problem: string | null;
  /** Checks something off, dismisses it, or undoes that. It counts at once,
   * and is saved in the background. Returns why it couldn't, or null.
   * `occurrences` is [""] for an item as a whole. */
  setState: (eventId: string, occurrences: string[], state: CheckState) => string | null;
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
  const [read, setRead] = useState(false);
  const latestRef = useRef(checkoffs);
  const openRef = useRef(true);
  /** The older files that something on screen may be in. */
  const neededRef = useRef(new Set<string>());

  const show = useCallback((next: Partial<Checkoffs>) => {
    if (!openRef.current) return;
    latestRef.current = { ...latestRef.current, ...next };
    setCheckoffs(latestRef.current);
  }, []);

  const readNeeded = useCallback(async () => {
    const { file } = latestRef.current;
    const lists = archivesFor(file, "");
    const archives = file.archives.filter((a) => lists.includes(a) || neededRef.current.has(a.eventId));
    if (archives.length > 0) show({ older: await readOlder(session, archives) });
  }, [session, show]);

  /** Asked while drawing, so it only takes note, and reads them after. */
  const need = useCallback(
    (archives: Archive[]) => {
      const missing = archives.filter((a) => !neededRef.current.has(a.eventId));
      if (missing.length === 0) return;
      for (const { eventId } of missing) neededRef.current.add(eventId);
      // Offline, they are asked for again after the next sync.
      queueMicrotask(() => void readNeeded().catch(() => {}));
    },
    [readNeeded]
  );

  const sync = useCallback(async () => {
    try {
      // Nobody gets a file before checking something off.
      if (!(await usesCheckoffs(session))) {
        if (openRef.current) setRead(true);
        return;
      }
      const { file } = await syncCheckoffs(session);
      // What was checked off meanwhile.
      applyChanges(file, waitingChanges(session));
      show({ file });
      await readNeeded();
      if (!openRef.current) return;
      setProblem(null);
      setRead(true);
    } catch (err) {
      // They keep waiting, and signing out says so.
      if (openRef.current && !isPassing(err)) setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [session, show, readNeeded]);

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

  const setState = useCallback(
    (eventId: string, occurrences: string[], state: CheckState) => {
      const { file } = latestRef.current;
      let failure: string | null = null;
      try {
        for (const occurrence of occurrences) {
          const what = { item: itemKey(eventId), occurrence, state };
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
  const setTicked = useCallback(
    (listId: string, entryIds: string[], ticked: boolean) => setState(listId, entryIds, ticked ? "done" : "none"),
    [setState]
  );

  return {
    checkoffs,
    ...useMemo(() => lookups(checkoffs, need), [checkoffs, need]),
    stateOf: useCallback((what) => stateOf(checkoffs, what), [checkoffs]),
    read,
    problem,
    setState,
    setTicked,
  };
}
