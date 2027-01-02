import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { doneLookup, isChecked, itemKey, type Checkable, type Checkoffs, type DoneLookup } from "../lib/checkoffs.js";
import { ApiError } from "../lib/http.js";
import type { DecryptedEvent } from "../lib/events.js";
import type { Session } from "../lib/session.js";
import { applyChanges, archivesFor, type Archive } from "../lib/stateFile.js";
import {
  addChange,
  applyToShared,
  isCheckoffKey,
  knownCheckoffs,
  knownSharedStates,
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
  isChecked: (what: Checkable) => boolean;
  /** Whether they were read from the server since the page was opened. Until
   * then, what is done may not look it. */
  read: boolean;
  /** Why check-offs can't be read or saved. Not set for being offline: they
   * are kept on this device then, and saved later. */
  problem: string | null;
  /** Checks something off, or undoes that. It counts at once, and is saved in
   * the background. Returns why it couldn't, or null. */
  setDone: (what: Checkable, done: boolean) => string | null;
  /** The same for entries of a list. */
  setTicked: (listId: string, entryIds: string[], ticked: boolean) => string | null;
}

/** Whether it only failed for now. */
const isPassing = (err: unknown) => err instanceof ApiError || err instanceof TypeError;

/**
 * This account's check-offs. They are read once the events are there
 * (`ready`; `events` say which are shared), and what is waiting on this device is saved then, after each
 * change and when the network is back.
 */
export function useCheckoffs(session: Session, ready: boolean, events: readonly DecryptedEvent[]): CheckoffsState {
  const eventsRef = useRef(events);
  useLayoutEffect(() => {
    eventsRef.current = events;
  }, [events]);
  const [checkoffs, setCheckoffs] = useState<Checkoffs>(() => ({
    file: knownCheckoffs(session),
    older: [],
    shared: knownSharedStates(session, events),
  }));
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
      if (!(await usesCheckoffs(session, eventsRef.current))) {
        if (openRef.current) setRead(true);
        return;
      }
      const { file, shared, problem } = await syncCheckoffs(session, eventsRef.current);
      // What was checked off meanwhile.
      const waiting = waitingChanges(session);
      applyChanges(file, waiting);
      applyToShared(session, shared, waiting);
      show({ file, shared });
      await readNeeded();
      if (!openRef.current) return;
      setProblem(problem);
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
      if (e.key && isCheckoffKey(session.userId, e.key)) {
        show({ file: knownCheckoffs(session), shared: knownSharedStates(session, eventsRef.current) });
      }
    };
    window.addEventListener("online", online);
    window.addEventListener("storage", stored);
    return () => {
      openRef.current = false;
      window.removeEventListener("online", online);
      window.removeEventListener("storage", stored);
    };
  }, [session, show, sync]);

  /** Changes when something is shared, here or elsewhere. */
  const files = events.map((event) => event.checkoffFile?.eventId).join();
  useEffect(() => {
    if (ready) void sync();
  }, [ready, sync, files]);

  /** `occurrences` is [""] for an item as a whole. */
  const set = useCallback(
    (eventId: string, occurrences: string[], done: boolean) => {
      const { file, shared } = latestRef.current;
      const group = shared.get(itemKey(eventId));
      let failure: string | null = null;
      try {
        for (const occurrence of occurrences) {
          const what = { item: itemKey(eventId), occurrence, state: done ? "done" : "none" } as const;
          const change = addChange(session, group?.file ?? file, what);
          if (group) applyToShared(session, shared, [change]);
          else applyChanges(file, [change]);
        }
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      show({ file, shared });
      void sync();
      return failure;
    },
    [session, show, sync]
  );
  const setDone = useCallback(
    ({ eventId, occurrence }: Checkable, done: boolean) => set(eventId, [occurrence], done),
    [set]
  );

  return {
    checkoffs,
    isDone: useMemo(() => doneLookup(checkoffs, need), [checkoffs, need]),
    isChecked: useCallback((what) => isChecked(checkoffs, what), [checkoffs]),
    read,
    problem,
    setDone,
    setTicked: set,
  };
}
