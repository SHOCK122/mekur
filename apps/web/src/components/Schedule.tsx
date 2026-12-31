import { useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { EventContent } from "@schedule-app/shared";
import type { EventsState } from "../hooks/useEvents.js";
import { hasStart } from "../lib/eventContent.js";
import { deadlineText, dueAt, timelineItems } from "../lib/deadline.js";
import type { DecryptedEvent } from "../lib/events.js";
import { firstOccurrence, hasOccurrence, withSkippedOccurrence } from "../lib/recurrence.js";
import { rankAtEnd } from "../lib/fractionalRank.js";
import { hiddenWithout, isHidden, NO_TAG, type TagChange } from "../lib/tags.js";
import type { Session } from "../lib/session.js";
import { isDone, VIEW_ONLY } from "../lib/checkoffs.js";
import { doneRows, goalRows, taskRows } from "../lib/taskList.js";
import { useCheckoffs } from "../hooks/useCheckoffs.js";
import { useHiddenTags } from "../hooks/useHiddenTags.js";
import { useToday } from "../hooks/useToday.js";
import { TaskList, type TaskListHandle } from "./TaskList.js";
import { Timeline, type TimelineHandle } from "./Timeline.js";
import { NewEventForm } from "./NewEventForm.js";
import { DoneNote, type JustChecked } from "./DoneNote.js";
import { AddedNote, when } from "./AddedNote.js";
import { EventEditPanel } from "./EventEditPanel.js";
import { ShareEvent } from "./ShareEvent.js";
import { ModalDialog } from "./ModalDialog.js";
import { HiddenEvents } from "./HiddenEvents.js";
import { TagFilter } from "./TagFilter.js";
import { TagManager } from "./TagManager.js";
import { UnreadableEvents } from "./UnreadableEvents.js";

interface ScheduleProps {
  session: Session;
  data: EventsState;
}

interface Editing {
  eventId: string;
  origin: DOMRect | null;
  /** The occurrence that was clicked, by the start the series gives it,
   * so "skip this one" and "only this one" act on that one rather than on
   * the start of the series. Absent when it was opened from the list of
   * events that have none. */
  occurrenceStart?: Date;
}

/** An event just added, or one that got a start or lost it. */
interface Added {
  eventId: string;
  /** Where it first is on the timeline. Null for a goal without a
   * deadline. */
  at: Date | null;
  text: string;
  /** Not added with the form, so the page stays where it is. */
  edited?: boolean;
  /** Only worth saying if its tags hide it. */
  onlyIfHidden?: boolean;
}

/** When it first happens or, without a start, is due. Null for what is
 * nowhere on the timeline. */
function firstTime(event: DecryptedEvent): Date | null {
  if (hasStart(event)) return firstOccurrence(event);
  return event.deadline === undefined ? null : dueAt(event.deadline);
}

/**
 * The signed-in view: the timeline, the create form, and the dialogs that
 * act on a single event. Data and persistence come from useEvents; this
 * component only decides what to show.
 */
export function Schedule({ session, data }: ScheduleProps) {
  const { events, offline, error, loading } = data;
  // Later loads, such as after adding the first event, leave the timeline
  // where it is: replacing it would lose the view and the focus.
  const [loadedOnce, setLoadedOnce] = useState(!loading);
  if (!loading && !loadedOnce) setLoadedOnce(true);
  const { hidden, setHidden } = useHiddenTags(session.userId, data.tags);
  const hides = (event: DecryptedEvent) => isHidden(event.privateDetails?.tags, hidden, data.tags);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [sharingId, setSharingId] = useState<string | null>(null);
  // Deleting a recurring event is ambiguous -- this occurrence, or all of
  // them? Rather than guess, hold the pending delete until the person says.
  const [pendingDelete, setPendingDelete] = useState<{ event: DecryptedEvent; occurrenceStart?: Date } | null>(
    null
  );

  /** Set after every add; becomes `outOfView` if it can't be seen. */
  const [added, setAdded] = useState<Added | null>(null);
  const [outOfView, setOutOfView] = useState<Added | null>(null);
  const timelineRef = useRef<TimelineHandle>(null);

  // Once the timeline has drawn the new event. Only then: the note doesn't
  // come and go as the view moves.
  useEffect(() => {
    if (!added) return;
    if (!added.at || (timelineRef.current && !timelineRef.current.isInView(added.eventId))) setOutOfView(added);
  }, [added]);

  // Gone once it is no longer true: the event was deleted, or moved.
  const outOfViewEvent = outOfView && events.find((e) => e.id === outOfView.eventId);
  const notedIsHidden = outOfViewEvent ? hides(outOfViewEvent) : false;
  const noted =
    outOfViewEvent &&
    (notedIsHidden || !outOfView.onlyIfHidden) &&
    (outOfView.at !== null || !hasStart(outOfViewEvent)) &&
    firstTime(outOfViewEvent)?.getTime() === outOfView.at?.getTime()
      ? outOfView
      : null;

  async function create(content: EventContent, tags?: TagChange): Promise<boolean> {
    setAdded(null);
    setOutOfView(null);
    const event = await data.create(content, tags);
    const at = event && firstTime(event);
    if (at) {
      const text = hasStart(event) ? `Added for ${when(at)}` : `Added, due ${deadlineText(event.deadline!)}`;
      setAdded({ eventId: event.id, at, text });
    }
    else if (event && !hasStart(event)) setAdded({ eventId: event.id, at: null, text: "Added to your goals" });
    return event !== null;
  }

  /** Set when the open event got a start or a deadline, or lost it, so that
   * it went elsewhere.
   * Said once its panel is gone: nothing behind that is read out. */
  const wentRef = useRef<Added | null>(null);

  async function saveOpened(event: DecryptedEvent, changes: Partial<EventContent>, shown: DecryptedEvent) {
    const saved = await data.change(event.id, changes, shown);
    if (saved) {
      const next = { ...shown, ...changes };
      const at = firstTime(next);
      wentRef.current = { eventId: event.id, at, text: "Saved", edited: true, onlyIfHidden: true };
      const went = (text: string) => (wentRef.current = { eventId: event.id, at, text, edited: true });
      const due = next.deadline && `due ${deadlineText(next.deadline)}`;
      if (hasStart(next)) {
        if (!hasStart(shown) && at) went(`Now on the timeline, ${when(at)}`);
      } else if (hasStart(shown)) went(due ? `Now one of your goals, ${due}` : "Now one of your goals");
      else if (due && !shown.deadline) went(`Now on the timeline, ${due}`);
      else if (!due && shown.deadline) went("No longer on the timeline, still one of your goals");
    }
    return saved;
  }

  const editingEvent = editing ? events.find((e) => e.id === editing.eventId) : undefined;
  const sharingEvent = sharingId ? events.find((e) => e.id === sharingId) : undefined;

  /** The start picked on the timeline for a new event, while its form is
   * open. */
  const [pickedStart, setPickedStart] = useState<Date | null>(null);

  const [managingTags, setManagingTags] = useState(false);
  const tagsButtonRef = useRef<HTMLButtonElement>(null);
  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { privateDetails } of events) {
      for (const id of privateDetails?.tags ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [events]);

  const today = useToday();
  const scheduled = useMemo(() => events.filter(hasStart), [events]);
  const { shown, hiddenOnes } = useMemo(() => {
    const isOut = (e: DecryptedEvent) => isHidden(e.privateDetails?.tags, hidden, data.tags);
    return { shown: events.filter((e) => !isOut(e)), hiddenOnes: events.filter(isOut) };
  }, [events, hidden, data.tags]);
  const onTimeline = useMemo(() => timelineItems(shown), [shown]);
  const hiddenToday = useMemo(() => taskRows(hiddenOnes, today).length > 0, [hiddenOnes, today]);
  const { checkoffs, problem, setDone } = useCheckoffs(session, !loading);
  const { tasks, goals, done, doneIds, doneToday } = useMemo(() => {
    // Also of hidden ones: one of those can still be opened.
    const ids = new Set(events.filter((e) => isDone(checkoffs, e)).map((e) => e.id));
    const finished = shown.filter((e) => ids.has(e.id));
    const open = shown.filter((e) => !ids.has(e.id));
    return {
      tasks: taskRows(open, today),
      goals: goalRows(open),
      done: doneRows(finished),
      doneIds: ids,
      doneToday: taskRows(finished, today).length > 0,
    };
  }, [events, shown, checkoffs, today]);

  const [checked, setChecked] = useState<JustChecked | null>(null);
  const [notChecked, setNotChecked] = useState<string | null>(null);
  // Gone once it is no longer true.
  const justChecked =
    checked && shown.some((e) => e.id === checked.eventId) && doneIds.has(checked.eventId) === checked.done
      ? checked
      : null;

  function check(event: { eventId: string; title: string; mayCheck: boolean | null }, finished: boolean) {
    const { eventId, title } = event;
    const failure = event.mayCheck ? setDone(eventId, finished) : VIEW_ONLY;
    setNotChecked(failure);
    setChecked(failure ? null : { eventId, title, done: finished, canUndo: true });
  }

  function undoCheck({ eventId, title, done: finished }: JustChecked) {
    // At once, so that its row is there to go to.
    flushSync(() => {
      const failure = setDone(eventId, !finished);
      setNotChecked(failure);
      setChecked(failure ? null : { eventId, title, done: !finished, canUndo: false });
    });
    if (!taskListRef.current?.show(eventId)) taskListRef.current?.focus();
  }
  /** As above, for what was checked off in the event's panel. */
  const checkedInPanelRef = useRef<JustChecked | null>(null);

  const hiddenEvents = useMemo(() => scheduled.filter((e) => !hasOccurrence(e)), [scheduled]);
  // Skipping the only occurrence left would take the event off the
  // timeline while it is still stored.
  const skippable =
    pendingDelete?.occurrenceStart &&
    hasStart(pendingDelete.event) &&
    hasOccurrence({
      ...pendingDelete.event,
      skippedOccurrences: withSkippedOccurrence(pendingDelete.event.skippedOccurrences, pendingDelete.occurrenceStart),
    })
      ? pendingDelete.occurrenceStart
      : null;

  const scheduleRef = useRef<HTMLDivElement>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  const deleteQuestionId = useId();
  /** What had focus when the event was opened: its label on the timeline,
   * or its row in the list. */
  const openerRef = useRef<HTMLElement | null>(null);
  const openedFromListRef = useRef(false);
  const taskListRef = useRef<TaskListHandle>(null);

  /** Puts focus back on the event that was opened. If that has gone, on the
   * timeline or the nearest row of the list, so nobody loses their place. */
  function returnFocus() {
    const opener = openerRef.current;
    if (opener?.isConnected && opener !== document.body) opener.focus();
    else if (openedFromListRef.current) taskListRef.current?.focus();
    else scheduleRef.current?.querySelector<HTMLElement>(".timeline-viewport")?.focus();
  }

  /** The opened label is about to go, so focus shouldn't return to it. */
  function openerIsGoing() {
    openerRef.current = null;
  }

  /** Closes the delete question to act on it. */
  function resolvePendingDelete() {
    openerIsGoing();
    setPendingDelete(null);
  }

  function requestDelete(event: DecryptedEvent, occurrenceStart?: Date) {
    setEditing(null);
    if (event.recurrence) {
      setPendingDelete({ event, occurrenceStart });
    } else {
      openerIsGoing();
      void data.remove(event.id);
    }
  }

  /** Skipping records an exception on the series rather than creating or
   * deleting rows -- the iCalendar EXDATE approach. */
  async function skipOccurrence(event: DecryptedEvent, occurrenceStart: Date) {
    resolvePendingDelete();
    await data.change(event.id, {
      skippedOccurrences: withSkippedOccurrence(event.skippedOccurrences, occurrenceStart),
    });
  }

  return (
    <div className="schedule" ref={scheduleRef}>
      {offline && (
        <p className="offline-banner" role="status">
          You&rsquo;re offline &mdash; showing your last synced events.
        </p>
      )}

      {loading && !loadedOnce && events.length === 0 ? (
        <p role="status" aria-live="polite">
          Loading&hellip;
        </p>
      ) : (
        <div className="schedule-views">
          <div className="tag-bar">
            <TagFilter tags={data.tags} hidden={hidden} hiddenCount={hiddenOnes.length} onChange={setHidden} />
            <button
              ref={tagsButtonRef}
              type="button"
              className="header-link"
              onClick={() => {
                data.clearError();
                setManagingTags(true);
              }}
            >
              Manage tags
            </button>
          </div>
          <div className="schedule-views-grid">
            <TaskList
              ref={taskListRef}
              day={today}
              tasks={tasks}
              goals={goals}
              tags={data.tags}
              done={done}
              doneToday={doneToday}
              hiddenToday={hiddenToday}
              onCheck={check}
              onOpen={(row, origin) => {
                data.clearError();
                openerRef.current = document.activeElement as HTMLElement | null;
                openedFromListRef.current = true;
                setEditing({ eventId: row.eventId, origin, occurrenceStart: row.kind === "task" ? row.recurrenceId : undefined });
              }}
            >
              <DoneNote checked={justChecked} problem={notChecked ?? problem} onUndo={undoCheck} />
            </TaskList>
            <Timeline
              ref={timelineRef}
              events={onTimeline}
              doneIds={doneIds}
              onEditEvent={(eventId, origin, occurrenceStart) => {
                data.clearError();
                openerRef.current = document.activeElement as HTMLElement | null;
                openedFromListRef.current = false;
                setEditing({ eventId, origin, occurrenceStart });
              }}
              onChangeEvent={(eventId, changes) => data.change(eventId, changes)}
              onNewEvent={(start) => {
                data.clearError();
                openerRef.current = document.activeElement as HTMLElement | null;
                openedFromListRef.current = false;
                setPickedStart(start);
              }}
            />
          </div>
        </div>
      )}

      {!loading && !data.sessionEnded && events.length === 0 && data.unreadable.length === 0 && (
        <p className="empty-state">No events yet. Add your first one below.</p>
      )}

      <NewEventForm
        onCreate={create}
        tags={data.tags}
        pickedStart={pickedStart}
        onPickedClose={() => {
          data.clearError();
          setPickedStart(null);
        }}
        returnFocus={returnFocus}
        saveError={error}
        nextRank={() => rankAtEnd(events.map((e) => e.rank).filter((r): r is string => Boolean(r)))}
      >
        <AddedNote
          text={noted && (notedIsHidden ? `${noted.text}, but hidden by its tags` : noted.text)}
          intoView={!noted?.edited}
          onShow={() => {
            // At once, so that it is there to go to.
            if (outOfViewEvent && notedIsHidden) {
              flushSync(() => setHidden(hiddenWithout(outOfViewEvent.privateDetails?.tags, hidden, data.tags)));
            }
            if (noted?.at) timelineRef.current?.show(noted.eventId, noted.at);
            else if (noted) taskListRef.current?.show(noted.eventId);
            setOutOfView(null);
          }}
        />
      </NewEventForm>

      <HiddenEvents
        events={hiddenEvents}
        onOpen={(eventId) => {
          data.clearError();
          openerRef.current = document.activeElement as HTMLElement | null;
          openedFromListRef.current = false;
          setEditing({ eventId, origin: null });
        }}
      />

      <UnreadableEvents
        events={data.unreadable}
        onRemove={(eventId) => void data.leave(eventId)}
        focusAfterRemove={() => scheduleRef.current?.querySelector<HTMLElement>(".timeline-viewport")?.focus()}
      />

      {error && !editingEvent && !pickedStart && !managingTags && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}

      {pendingDelete && (
        <ModalDialog
          label="Delete recurring event"
          describedBy={deleteQuestionId}
          // Not the first button: Enter still held down from pressing
          // Delete would answer the question before it was read.
          initialFocus={cancelDeleteRef}
          onClose={() => setPendingDelete(null)}
          returnFocus={returnFocus}
        >
          <div className="delete-choice">
            <p id={deleteQuestionId}>
              &ldquo;{pendingDelete.event.title}&rdquo; repeats
              {skippable
                ? ". Skip just this one, or delete the whole series?"
                : `, but has no ${pendingDelete.occurrenceStart ? "other " : ""}occurrences left. Delete the whole series?`}
            </p>
            <div className="delete-choice-actions">
              {skippable && (
                <button type="button" onClick={() => skipOccurrence(pendingDelete.event, skippable)}>
                  Skip this one
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  resolvePendingDelete();
                  void data.remove(pendingDelete.event.id);
                }}
              >
                Delete whole series
              </button>
              <button
                ref={cancelDeleteRef}
                type="button"
                className="header-link"
                onClick={() => setPendingDelete(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </ModalDialog>
      )}

      {managingTags && (
        <TagManager
          tags={data.tags}
          counts={tagCounts}
          onAdd={data.addTag}
          onRename={data.renameTag}
          onDelete={async (id) => {
            const deleted = await data.deleteTag(id);
            // Its items may have no tag now, and shouldn't go with it.
            if (deleted && hidden.has(NO_TAG)) setHidden([...hidden].filter((other) => other !== NO_TAG && other !== id));
            return deleted;
          }}
          saveError={error}
          clearError={data.clearError}
          onClose={() => {
            setManagingTags(false);
            data.clearError();
          }}
          returnFocus={() => tagsButtonRef.current?.focus()}
        />
      )}

      {sharingEvent && (
        <ModalDialog
          label={`Share ${sharingEvent.title || "untitled event"}`}
          onClose={() => setSharingId(null)}
          returnFocus={returnFocus}
        >
          <ShareEvent session={session} event={sharingEvent} onClose={() => setSharingId(null)} />
        </ModalDialog>
      )}

      {editing && editingEvent && (
        <EventEditPanel
          key={editingEvent.id}
          event={editingEvent}
          origin={editing.origin}
          occurrence={editing.occurrenceStart}
          saveError={error}
          done={doneIds.has(editingEvent.id)}
          onDone={(finished) => {
            const failure = setDone(editingEvent.id, finished);
            if (!failure) {
              const { id: eventId, title } = editingEvent;
              checkedInPanelRef.current = { eventId, title, done: finished, canUndo: true };
            }
            return failure;
          }}
          tags={data.tags}
          onSaveTags={async (change) => {
            const saved = await data.changeItemTags(editingEvent.id, change);
            if (saved) {
              const { id: eventId } = editingEvent;
              wentRef.current = { eventId, at: firstTime(editingEvent), text: "Saved", edited: true, onlyIfHidden: true };
            }
            return saved;
          }}
          onSave={(changes, shown) => saveOpened(editingEvent, changes, shown)}
          onDelete={() => requestDelete(editingEvent, editing.occurrenceStart)}
          onLeave={() => {
            openerIsGoing();
            setEditing(null);
            void data.leave(editingEvent.id);
          }}
          onShare={() => {
            setEditing(null);
            setSharingId(editingEvent.id);
          }}
          onClose={() => {
            setEditing(null);
            data.clearError();
            if (wentRef.current) setOutOfView(wentRef.current);
            wentRef.current = null;
            if (checkedInPanelRef.current) {
              setNotChecked(null);
              setChecked(checkedInPanelRef.current);
            }
            checkedInPanelRef.current = null;
          }}
          returnFocus={returnFocus}
        />
      )}
    </div>
  );
}
