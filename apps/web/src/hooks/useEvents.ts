import { useCallback, useEffect, useRef, useState } from "react";
import type { EventContent } from "@schedule-app/shared";
import {
  listEvents,
  createEvent,
  updateEvent,
  deleteEvent,
  leaveEvent,
  type DecryptedEvent,
  type UnreadableEvent,
} from "../lib/events.js";
import { ChangedElsewhereError } from "../lib/mergeChanges.js";
import { ConnectionError, onSessionEnded, SessionEndedError } from "../lib/http.js";
import { loadEventCache, loadTagCache, saveEventCache } from "../lib/eventCache.js";
import type { TagDefinition } from "../lib/itemDetails.js";
import type { NestingChange } from "../lib/nesting.js";
import { addTag, changeItemTags, changeNesting, deleteTag, renameTag } from "../lib/keyring.js";
import type { TagChange } from "../lib/tags.js";
import type { Session } from "../lib/session.js";

export interface EventsState {
  events: DecryptedEvent[];
  /** Held, but can't be shown. Empty while an older copy is shown. */
  unreadable: UnreadableEvent[];
  /** The person's own tags. */
  tags: TagDefinition[];
  loading: boolean;
  /** Why the last synced copy is shown: the network failed, or it works and
   * loading failed. Null when what is shown was just read. */
  stale: "offline" | "failed" | null;
  /** True once the server has refused this session. What was loaded before
   * stays, but nothing more can be loaded or saved. */
  sessionEnded: boolean;
  error: string | null;
  clearError: () => void;
  refresh: () => Promise<void>;
  /** Shows what was just saved. Reading it back can fail, and must not make
   * it look lost. */
  showSaved: (eventId: string, changes: Partial<EventContent>) => void;
  /** Resolves to the new event, or null (with `error` set). `parent` is the
   * id of the item to put it under. */
  create: (content: EventContent, tags?: TagChange, parent?: string) => Promise<DecryptedEvent | null>;
  /** Applies changes to an event and saves it. Pass only the fields that
   * were changed: the others keep what is stored, which another device may
   * have changed. Resolves false (with `error` set) rather than throwing,
   * so callers can stay simple.
   *
   * `shown` is the event as the person saw it when they began, for a form
   * that stays open while the event is read again. A field that another
   * device changed since is refused once, with a message; saving again
   * replaces it. */
  change: (eventId: string, changes: Partial<EventContent>, shown?: DecryptedEvent) => Promise<boolean>;
  /** Deletes for everyone (edit capability required). */
  remove: (eventId: string) => Promise<boolean>;
  /** Removes from this account's schedule only. */
  leave: (eventId: string) => Promise<boolean>;
  /** Changes which tags an event has. Needs no permission to edit it: they
   * are the person's own. */
  changeItemTags: (eventId: string, change: TagChange) => Promise<boolean>;
  /** Changes which item an event is under. Also the person's own. */
  changeNesting: (change: NestingChange) => Promise<boolean>;
  addTag: (name: string) => Promise<boolean>;
  renameTag: (id: string, name: string) => Promise<boolean>;
  /** Takes it off every event too. */
  deleteTag: (id: string) => Promise<boolean>;
}

/**
 * The schedule's data: loading through the keyring, the offline fallback,
 * and every mutation. Every mutation re-reads from the server afterwards
 * rather than patching local state, so what's shown is always what's
 * stored -- including anything another device changed meanwhile.
 */
export function useEvents(session: Session): EventsState {
  const [events, setEvents] = useState<DecryptedEvent[]>(() => loadEventCache(session.userId) ?? []);
  const [unreadable, setUnreadable] = useState<UnreadableEvent[]>([]);
  const [tags, setTags] = useState<TagDefinition[]>(() => loadTagCache(session.userId));
  const [loading, setLoading] = useState(true);
  const [stale, setStale] = useState<EventsState["stale"]>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => onSessionEnded((token) => token === session.token && setSessionEnded(true)),
    [session]
  );

  /** What this device last read, when it began reading, and what it has
   * saved itself, in the order that happened. A change made before a save has
   * been read back is based on both: without the second, this device's own
   * save would look like another device's. */
  const knownRef = useRef({ events, readAt: 0 });
  const savedRef = useRef<{ eventId: string; at: number; changes: Partial<EventContent> }[]>([]);
  const clockRef = useRef(0);
  /** Versions given as `shown` whose conflict the person was told about. */
  const toldRef = useRef(new WeakSet<DecryptedEvent>());
  /** Changes are saved one at a time, so that each knows the one before. */
  const lastChangeRef = useRef<Promise<unknown>>(Promise.resolve());

  const refresh = useCallback(async () => {
    const readAt = ++clockRef.current;
    setLoading(true);
    try {
      const list = await listEvents(session);
      if (readAt > knownRef.current.readAt) {
        knownRef.current = { events: list.events, readAt };
        savedRef.current = savedRef.current.filter((s) => s.at > readAt);
      }
      setEvents(list.events);
      setUnreadable(list.unreadable);
      setTags(list.tags);
      saveEventCache(session.userId, list.events, list.tags);
      setStale(null);
    } catch (err) {
      // `sessionEnded` says what is wrong. The network works.
      if (err instanceof SessionEndedError) {
        setStale(null);
        return;
      }
      // A cached copy keeps the schedule usable; that's a status note, not a
      // blocking error.
      const cached = loadEventCache(session.userId);
      if (cached) {
        setEvents(cached);
        setTags(loadTagCache(session.userId));
        setUnreadable([]);
        setStale(err instanceof ConnectionError ? "offline" : "failed");
      } else {
        setError(err instanceof Error ? err.message : "Could not load events");
      }
    } finally {
      setLoading(false);
    }
  }, [session]);

  const showSaved = useCallback(
    (eventId: string, changes: Partial<EventContent>) => {
      const changed = (list: DecryptedEvent[]) => list.map((e) => (e.id === eventId ? { ...e, ...changes } : e));
      setEvents(changed);
      // What is shown when reading fails.
      const cached = loadEventCache(session.userId);
      if (cached) saveEventCache(session.userId, changed(cached), loadTagCache(session.userId));
    },
    [session]
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Runs a mutation, then refreshes. Errors become `error`. */
  const run = useCallback(
    async (action: () => Promise<unknown>, failure: string): Promise<boolean> => {
      setError(null);
      try {
        await action();
        await refresh();
        return true;
      } catch (err) {
        // Shows what the message is about.
        if (err instanceof ChangedElsewhereError) await refresh();
        setError(err instanceof Error ? err.message : failure);
        return false;
      }
    },
    [refresh]
  );

  return {
    events,
    unreadable,
    tags,
    loading,
    stale,
    sessionEnded,
    error,
    clearError: () => setError(null),
    refresh,
    showSaved,
    create: async (content, itemTags, parent) => {
      let created: DecryptedEvent | null = null;
      await run(async () => {
        created = await createEvent(session, content, itemTags, parent);
      }, "Could not create the event");
      return created;
    },
    change: (eventId, changes, shown) => {
      if (!events.some((e) => e.id === eventId)) return Promise.resolve(false);
      return run(() => {
        const save = lastChangeRef.current.then(async () => {
          const target = knownRef.current.events.find((e) => e.id === eventId);
          if (!target) throw new ChangedElsewhereError();
          const base = { ...(shown && !toldRef.current.has(shown) ? shown : target) };
          for (const saved of savedRef.current) if (saved.eventId === eventId) Object.assign(base, saved.changes);
          try {
            const merged = await updateEvent(session, base, changes);
            savedRef.current.push({ eventId, at: ++clockRef.current, changes: merged });
          } catch (err) {
            if (shown && err instanceof ChangedElsewhereError) toldRef.current.add(shown);
            throw err;
          }
        });
        lastChangeRef.current = save.catch(() => {});
        return save;
      }, "Could not save the change");
    },
    remove: (eventId) => run(() => deleteEvent(session, eventId), "Could not delete the event"),
    leave: (eventId) => run(() => leaveEvent(session, eventId), "Could not remove the event"),
    changeItemTags: (eventId, change) =>
      run(() => changeItemTags(session, eventId, change), "Could not save the tags"),
    changeNesting: (change) => run(() => changeNesting(session, change), "Could not save the change"),
    addTag: (name) => run(() => addTag(session, name), "Could not add the tag"),
    renameTag: (id, name) => run(() => renameTag(session, id, name), "Could not rename the tag"),
    deleteTag: (id) => run(() => deleteTag(session, id), "Could not delete the tag"),
  };
}
