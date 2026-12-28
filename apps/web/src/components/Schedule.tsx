import { useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { EventContent } from "@schedule-app/shared";
import type { EventsState } from "../hooks/useEvents.js";
import { hasStart } from "../lib/eventContent.js";
import type { DecryptedEvent } from "../lib/events.js";
import { firstOccurrence, hasOccurrence, withSkippedOccurrence } from "../lib/recurrence.js";
import { rankAtEnd } from "../lib/fractionalRank.js";
import type { Session } from "../lib/session.js";
import { checkable, VIEW_ONLY, type Checkable } from "../lib/checkoffs.js";
import { doneKey, taskKey, todaysList, type ListRow } from "../lib/taskList.js";
import { useCheckoffs } from "../hooks/useCheckoffs.js";
import { useCarryFrom } from "../hooks/useCarryFrom.js";
import { useMinute, useToday } from "../hooks/useToday.js";
import { startingAgain } from "../lib/occurrenceKeys.js";
import { TaskList, type TaskListHandle } from "./TaskList.js";
import { Timeline, type TimelineHandle } from "./Timeline.js";
import { NewEventForm } from "./NewEventForm.js";
import { DoneNote, type JustChecked } from "./DoneNote.js";
import { AddedNote, when } from "./AddedNote.js";
import { EventEditPanel } from "./EventEditPanel.js";
import { ShareEvent } from "./ShareEvent.js";
import { ModalDialog } from "./ModalDialog.js";
import { HiddenEvents } from "./HiddenEvents.js";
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
  /** When it first happens. Null for a goal. */
  at: Date | null;
  text: string;
  /** Not added with the form, so the page stays where it is. */
  edited?: boolean;
}

/** When it first happens. Null for a goal, and for a repeat that never does. */
const firstTime = (event: DecryptedEvent) => (hasStart(event) ? firstOccurrence(event) : null);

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
  const noted =
    outOfViewEvent &&
    hasStart(outOfViewEvent) === (outOfView.at !== null) &&
    firstTime(outOfViewEvent)?.getTime() === outOfView.at?.getTime()
      ? outOfView
      : null;

  async function create(content: EventContent): Promise<boolean> {
    setAdded(null);
    setOutOfView(null);
    // Added today with an earlier start, it wasn't missed all that time.
    const early = hasStart(content) && content.recurrence && new Date(content.startTime) < today.start;
    const history = early ? startingAgain(null, content, new Date()) : undefined;
    const event = await data.create(history ? { ...content, history } : content);
    const at = event && firstTime(event);
    if (at) setAdded({ eventId: event.id, at, text: `Added for ${when(at)}` });
    else if (event && !hasStart(event)) setAdded({ eventId: event.id, at: null, text: "Added to your goals" });
    return event !== null;
  }

  /** Set when the open event got a start or lost it, so it went elsewhere.
   * Said once its panel is gone: nothing behind that is read out. */
  const wentRef = useRef<Added | null>(null);

  async function saveOpened(event: DecryptedEvent, changes: Partial<EventContent>, shown: DecryptedEvent) {
    const saved = await data.change(event.id, changes, shown);
    if (saved && "startTime" in changes) {
      const next = { ...shown, ...changes };
      const at = firstTime(next);
      if (hasStart(shown) && !at) {
        wentRef.current = { eventId: event.id, at: null, text: "Now one of your goals", edited: true };
      }
      else if (!hasStart(shown) && at) {
        wentRef.current = { eventId: event.id, at, text: `Now on the timeline, ${when(at)}`, edited: true };
      }
    }
    return saved;
  }

  const editingEvent = editing ? events.find((e) => e.id === editing.eventId) : undefined;
  const sharingEvent = sharingId ? events.find((e) => e.id === sharingId) : undefined;

  /** The start picked on the timeline for a new event, while its form is
   * open. */
  const [pickedStart, setPickedStart] = useState<Date | null>(null);

  const today = useToday();
  const scheduled = useMemo(() => events.filter(hasStart), [events]);
  const { isDone, isChecked, read, problem, setDone } = useCheckoffs(session, !loading);
  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  // Only what repeats within a day changes as the day goes on.
  const now = useMinute(events.some((e) => e.recurrence?.freq === "HOURLY" || e.recurrence?.freq === "MINUTELY"));
  const carryFrom = useCarryFrom(session, read && !offline && !data.sessionEnded && events.length > 0, today.start);
  const { tasks, goals, done, doneToday, pastEvents } = useMemo(
    () => todaysList(events, today, now, carryFrom, isDone),
    [events, today, now, carryFrom, isDone]
  );

  const [checked, setChecked] = useState<JustChecked | null>(null);
  const [notChecked, setNotChecked] = useState<string | null>(null);
  // Gone once it is no longer true.
  const justChecked = checked && byId.has(checked.eventId) && isChecked(checked) === checked.done ? checked : null;

  const whatIs = (row: ListRow): Checkable =>
    checkable(byId.get(row.eventId)!, row.kind === "goal" ? undefined : row.recurrenceId);

  function check(row: ListRow, finished: boolean) {
    const what = whatIs(row);
    const failure = row.mayCheck ? setDone(what, finished) : VIEW_ONLY;
    setNotChecked(failure);
    const key = finished ? row.key : row.key.slice(doneKey("").length);
    setChecked(failure ? null : { ...what, row: key, title: row.title, done: finished, canUndo: true });
  }

  function undoCheck({ eventId, occurrence, row, title, done: finished }: JustChecked) {
    // At once, so that its row is there to go to.
    flushSync(() => {
      const failure = setDone({ eventId, occurrence }, !finished);
      setNotChecked(failure);
      setChecked(failure ? null : { eventId, occurrence, row, title, done: !finished, canUndo: false });
    });
    const list = taskListRef.current;
    if (!(list?.show(row) || list?.show(doneKey(row)))) list?.focus();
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
          <div className="schedule-views-grid">
            <TaskList
              ref={taskListRef}
              day={today}
              tasks={tasks}
              goals={goals}
              done={done}
              doneToday={doneToday}
              pastEvents={pastEvents}
              onCheck={check}
              onOpen={(row, origin) => {
                data.clearError();
                openerRef.current = document.activeElement as HTMLElement | null;
                openedFromListRef.current = true;
                setEditing({ eventId: row.eventId, origin, occurrenceStart: row.kind === "goal" ? undefined : row.recurrenceId });
              }}
            >
              <DoneNote checked={justChecked} problem={notChecked ?? problem} onUndo={undoCheck} />
            </TaskList>
            <Timeline
              ref={timelineRef}
              events={scheduled}
              isDone={isDone}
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
          text={noted?.text ?? null}
          intoView={!noted?.edited}
          onShow={() => {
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

      {error && !editingEvent && !pickedStart && (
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
          done={isDone(editingEvent, editing.occurrenceStart)}
          onDone={(finished) => {
            const what = checkable(editingEvent, editing.occurrenceStart);
            const failure = setDone(what, finished);
            if (!failure) {
              const row = taskKey(editingEvent, editing.occurrenceStart);
              checkedInPanelRef.current = { ...what, row, title: editingEvent.title, done: finished, canUndo: true };
            }
            return failure;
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
