import { useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { EventContent } from "@schedule-app/shared";
import type { EventsState } from "../hooks/useEvents.js";
import { hasStart } from "../lib/eventContent.js";
import { deadlineText, dueAt, howNear, isSoon, isTimeIn, timelineItems } from "../lib/deadline.js";
import type { DecryptedEvent } from "../lib/events.js";
import { firstOccurrence, hasOccurrence, withSkippedOccurrence } from "../lib/recurrence.js";
import { rankAtEnd } from "../lib/fractionalRank.js";
import { isList } from "../lib/lists.js";
import { hiddenWithout, isHidden, NO_TAG, withSharedTags, type TagChange } from "../lib/tags.js";
import type { Session } from "../lib/session.js";
import { checkable, VIEW_ONLY, type Checkable } from "../lib/checkoffs.js";
import { doneKey, rowsIn, taskKey, taskRows, todaysList, type ListRow, type TaskRow } from "../lib/taskList.js";
import { arranged } from "../lib/taskOrder.js";
import type { CheckState } from "../lib/stateFile.js";
import { useUnfolded } from "../hooks/useUnfolded.js";
import { nestRows, nextAfter, placedOf, treeOf, withNext, type NestingChange } from "../lib/nesting.js";
import { useCheckoffs } from "../hooks/useCheckoffs.js";
import { useHiddenTags } from "../hooks/useHiddenTags.js";
import { useCarryFrom } from "../hooks/useCarryFrom.js";
import { useMinute, useToday } from "../hooks/useToday.js";
import { startingAgain } from "../lib/occurrenceKeys.js";
import { TaskList, type TaskListHandle } from "./TaskList.js";
import { Timeline, type TimelineHandle } from "./Timeline.js";
import { NewEventForm } from "./NewEventForm.js";
import { RescheduleDialog } from "./RescheduleDialog.js";
import { DoneNote, type JustChecked } from "./DoneNote.js";
import { AddedNote, when } from "./AddedNote.js";
import { EventEditPanel } from "./EventEditPanel.js";
import { ShareEvent } from "./ShareEvent.js";
import { Lists } from "./Lists.js";
import { ModalDialog } from "./ModalDialog.js";
import { HiddenEvents } from "./HiddenEvents.js";
import { itemName, NestingFields } from "./NestingFields.js";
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
  const { stale, error, loading } = data;
  /** Lists have a place of their own. `events` is everything else. */
  const { events, lists } = useMemo(
    () => ({ events: data.events.filter((e) => !isList(e)), lists: data.events.filter(isList) }),
    [data.events]
  );
  const [openListId, setOpenListId] = useState<string | null>(null);
  // It was deleted or left elsewhere. Should it come back, it stays closed.
  const isListOpen = lists.some((list) => list.id === openListId);
  if (openListId && !isListOpen && !loading) setOpenListId(null);
  // Later loads, such as after adding the first event, leave the timeline
  // where it is: replacing it would lose the view and the focus.
  const [loadedOnce, setLoadedOnce] = useState(!loading);
  if (!loading && !loadedOnce) setLoadedOnce(true);
  /** With the shared tags of the items. */
  const { tags: allTags, of: tagsOf } = useMemo(() => withSharedTags(data.tags, events), [data.tags, events]);
  const { hidden, setHidden } = useHiddenTags(session.userId, allTags);
  const hides = (event: DecryptedEvent) => isHidden(tagsOf.get(event.id), hidden, allTags);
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
    // Added today with an earlier start, it wasn't missed all that time.
    const early = hasStart(content) && content.recurrence && new Date(content.startTime) < today.start;
    const history = early ? startingAgain(null, content, new Date()) : undefined;
    const event = await data.create(history ? { ...content, history } : content, tags);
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
    const saved = await changeEvent(event.id, changes, shown);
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
  function closeSharing() {
    setSharingId(null);
    data.clearError();
  }
  const sharingEvent = sharingId ? data.events.find((e) => e.id === sharingId) : undefined;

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

  const nextRank = () => rankAtEnd(events.map((e) => e.rank).filter((r): r is string => Boolean(r)));

  const { unfolded, fold, unfoldForNow } = useUnfolded(session.userId);
  /** The item whose place among others is being changed, from the list. */
  const [arrangingId, setArrangingId] = useState<string | null>(null);
  const arranging = arrangingId ? events.find((e) => e.id === arrangingId) : undefined;
  /** What became of the items under one that was removed. */
  const [freed, setFreed] = useState<string | null>(null);

  const today = useToday();
  const scheduled = useMemo(() => events.filter(hasStart), [events]);
  const { shown, hiddenOnes } = useMemo(() => {
    const isOut = (e: DecryptedEvent) => isHidden(tagsOf.get(e.id), hidden, allTags);
    return { shown: events.filter((e) => !isOut(e)), hiddenOnes: events.filter(isOut) };
  }, [events, hidden, allTags, tagsOf]);
  const onTimeline = useMemo(() => timelineItems(shown), [shown]);
  const { checkoffs, isDone, isSettled, stateOf, read, problem, setState, setTicked } = useCheckoffs(session, !loading);
  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  // Only what repeats within a day, or is due at a time today, changes as the
  // day goes on.
  const now = useMinute(
    events.some(
      (e) =>
        e.recurrence?.freq === "HOURLY" ||
        e.recurrence?.freq === "MINUTELY" ||
        (e.deadline !== undefined && isTimeIn(e.deadline, today)) ||
        (e.dueAfter !== undefined && ("minutes" in e.dueAfter || e.dueAfter.time !== undefined))
    )
  );
  const hiddenToday = useMemo(
    () =>
      taskRows(hiddenOnes, today).length > 0 ||
      hiddenOnes.some((e) => e.deadline && !e.recurrence && !isSettled(e) && isSoon(howNear(e.deadline, today.start, now))),
    [hiddenOnes, today, now, isSettled]
  );
  const carryFrom = useCarryFrom(session, read && !stale && !data.sessionEnded && events.length > 0, today.start);
  const { tasks, goals, done, doneToday, past } = useMemo(() => {
    const list = todaysList(shown, today, now, carryFrom, isDone, isSettled);
    const next = withNext(list, events);
    return { ...list, ...arranged(nestRows(next.tasks, next.goals, events)) };
  }, [events, shown, today, now, carryFrom, isDone, isSettled]);

  /** Over or done: nothing new is put under these. What is still on the list
   * from an earlier day isn't over. */
  const over = useMemo(() => {
    const listed = new Set(rowsIn(tasks).map((row) => row.eventId));
    const isOver = (e: DecryptedEvent) =>
      isDone(e) ||
      (!listed.has(e.id) && hasStart(e) && !e.recurrence && !(e.continuous && !e.endTime) && new Date(e.endTime ?? e.startTime) < today.start);
    return new Set(events.filter(isOver).map((e) => e.id));
  }, [events, tasks, isDone, today]);

  async function changeNesting(change: NestingChange): Promise<boolean> {
    const saved = await data.changeNesting(change);
    if (saved && change.kind === "under") unfoldForNow([change.parent]);
    return saved;
  }

  async function addUnder(parent: string, title: string): Promise<"shown" | "hidden" | null> {
    const added = await data.create({ title, rank: nextRank() }, undefined, parent);
    if (!added) return null;
    unfoldForNow([parent]);
    // It has no tags yet.
    return isHidden([], hidden, allTags) ? "hidden" : "shown";
  }

  function parentName(event: DecryptedEvent): string | null {
    const parent = treeOf(placedOf(events)).parents.get(event.id);
    return parent ? itemName(events.find((e) => e.id === parent)) : null;
  }

  /** Deletes an item or takes it off this schedule, and says what became of
   * those under it. */
  async function removeItem(eventId: string, how: "remove" | "leave") {
    setFreed(null);
    const title = itemName(events.find((e) => e.id === eventId));
    const count = events.filter((e) => e.privateDetails?.parent === eventId).length;
    const parent = treeOf(placedOf(events)).parents.get(eventId);
    if (!(await data[how](eventId)) || count === 0) return;
    const where = parent ? `under ${itemName(events.find((e) => e.id === parent))}` : "on their own";
    setFreed(
      `“${title}” was removed. ${count === 1 ? "The item" : `The ${count} items`} under it ${count === 1 ? "is" : "are"} now ${
        count === 1 && !parent ? "on its own" : where
      }.`
    );
  }

  const [checked, setChecked] = useState<JustChecked | null>(null);
  const [notChecked, setNotChecked] = useState<string | null>(null);
  // Gone once it is no longer true.
  const justChecked =
    checked &&
    shown.some((e) => e.id === checked.eventId) &&
    checked.occurrences.every((occurrence) => stateOf({ eventId: checked.eventId, occurrence }) === checked.state)
      ? checked
      : null;
  /** What was just rescheduled, in words. */
  const [moved, setMoved] = useState<string | null>(null);

  /** Checks a row off, dismisses it, or undoes that. */
  function settle(row: ListRow, state: CheckState) {
    const event = byId.get(row.eventId)!;
    const occurrences = [
      row.kind === "goal" ? undefined : row.recurrenceId,
      ...(row.kind === "task" ? (row.also ?? []) : []),
    ].map((start) => checkable(event, start).occurrence);
    const was = stateOf({ eventId: row.eventId, occurrence: occurrences[0]! });
    const failure = row.mayCheck || state === "dismissed" ? setState(row.eventId, occurrences, state) : VIEW_ONLY;
    setNotChecked(failure);
    setMoved(null);
    const key = row.kind === "done" ? row.key.slice(doneKey("").length) : row.key;
    setChecked(failure ? null : { eventId: row.eventId, occurrences, row: key, title: row.title, state, was, canUndo: true });
  }

  function undoCheck({ eventId, occurrences, row, title, state, was }: JustChecked) {
    // At once, so that its row is there to go to.
    flushSync(() => {
      const failure = setState(eventId, occurrences, was);
      setNotChecked(failure);
      setChecked(failure ? null : { eventId, occurrences, row, title, state: was, was: state, undid: state, canUndo: false });
    });
    const list = taskListRef.current;
    if (!(list?.show(row) || list?.show(doneKey(row)))) list?.focus();
  }

  const [rescheduling, setRescheduling] = useState<TaskRow | null>(null);
  const reschedulingEvent = rescheduling ? byId.get(rescheduling.eventId) : undefined;

  /** Something dismissed that gets another time is asked about again. */
  async function changeEvent(eventId: string, changes: Partial<EventContent>, shown?: DecryptedEvent) {
    const saved = await data.change(eventId, changes, shown);
    const what = { eventId, occurrence: "" };
    if (saved && changes.startTime && !byId.get(eventId)?.recurrence && stateOf(what) === "dismissed") {
      setState(eventId, [what.occurrence], "none");
    }
    return saved;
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
      void removeItem(event.id, "remove");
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
      {stale && (
        <p className="offline-banner" role="status">
          {stale === "offline" ? "You’re offline" : "Your schedule couldn’t be updated just now"} &mdash; showing your last
          synced events.
        </p>
      )}

      {loading && !loadedOnce && events.length === 0 ? (
        <p role="status" aria-live="polite">
          Loading&hellip;
        </p>
      ) : (
        <div className="schedule-views">
          <div className="tag-bar">
            <TagFilter tags={allTags} hidden={hidden} hiddenCount={hiddenOnes.length} onChange={setHidden} />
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
              tags={allTags}
              tagsOf={tagsOf}
              done={done}
              doneToday={doneToday}
              past={past}
              hiddenToday={hiddenToday}
              onCheck={(row, finished) => settle(row, finished ? "done" : "none")}
              onDismiss={(row) => settle(row, "dismissed")}
              onReschedule={(row) => {
                data.clearError();
                openerRef.current = document.activeElement as HTMLElement | null;
                openedFromListRef.current = true;
                setRescheduling(row);
              }}
              unfolded={unfolded}
              onFold={fold}
              onShowIn={unfoldForNow}
              onArrange={(row) => {
                data.clearError();
                openerRef.current = document.activeElement as HTMLElement | null;
                openedFromListRef.current = true;
                setArrangingId(row.eventId);
              }}
              onOpen={(row, origin) => {
                data.clearError();
                openerRef.current = document.activeElement as HTMLElement | null;
                openedFromListRef.current = true;
                setEditing({ eventId: row.eventId, origin, occurrenceStart: row.kind === "goal" ? undefined : row.recurrenceId });
              }}
            >
              <DoneNote
                checked={justChecked}
                problem={notChecked ?? problem}
                next={justChecked && nextAfter(rowsIn([...tasks, ...goals]), justChecked.eventId, events)?.title}
                said={moved}
                onUndo={undoCheck}
              />
            </TaskList>
            <Timeline
              ref={timelineRef}
              events={onTimeline}
              isDone={isDone}
              isSettled={isSettled}
              onEditEvent={(eventId, origin, occurrenceStart) => {
                data.clearError();
                openerRef.current = document.activeElement as HTMLElement | null;
                openedFromListRef.current = false;
                setEditing({ eventId, origin, occurrenceStart });
              }}
              onChangeEvent={(eventId, changes) => changeEvent(eventId, changes)}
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

      <p role="status" className="freed-note">
        {freed}
      </p>

      {(!loading || loadedOnce || data.events.length > 0) && (
        <Lists
          session={session}
          lists={lists}
          checkoffs={checkoffs}
          problem={problem}
          setTicked={setTicked}
          data={data}
          openId={openListId}
          onOpen={setOpenListId}
          onShare={(listId, opener) => {
            openerRef.current = opener;
            setSharingId(listId);
          }}
        />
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
        nextRank={nextRank}
      >
        <AddedNote
          text={noted && (notedIsHidden ? `${noted.text}, but hidden by its tags` : noted.text)}
          intoView={!noted?.edited}
          onShow={() => {
            // At once, so that it is there to go to.
            if (outOfViewEvent && notedIsHidden) {
              flushSync(() => setHidden(hiddenWithout(tagsOf.get(outOfViewEvent.id), hidden, allTags)));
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
        onRemove={(eventId) => void removeItem(eventId, "leave")}
        focusAfterRemove={() => scheduleRef.current?.querySelector<HTMLElement>(".timeline-viewport")?.focus()}
      />

      {error && !editingEvent && !pickedStart && !managingTags && !arranging && !rescheduling && !sharingEvent && !isListOpen && (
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
                  void removeItem(pendingDelete.event.id, "remove");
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

      {arranging && (
        <ModalDialog
          label={`Arrange ${itemName(arranging)}`}
          onClose={() => {
            setArrangingId(null);
            data.clearError();
          }}
          returnFocus={returnFocus}
        >
          <div className="arrange-dialog">
            <h2>{itemName(arranging)}</h2>
            <NestingFields
              event={arranging}
              events={events}
              over={over}
              onChange={changeNesting}
              onAdd={(title) => addUnder(arranging.id, title)}
            />
            {error && (
              <p className="auth-error" role="alert">
                {error}
              </p>
            )}
            <button
              type="button"
              className="header-link"
              onClick={() => {
                setArrangingId(null);
                data.clearError();
              }}
            >
              Close
            </button>
          </div>
        </ModalDialog>
      )}

      {rescheduling && reschedulingEvent && hasStart(reschedulingEvent) && (
        <RescheduleDialog
          event={reschedulingEvent}
          recurrenceId={rescheduling.recurrenceId}
          onSave={async (changes, start) => {
            const saved = await changeEvent(reschedulingEvent.id, changes, reschedulingEvent);
            if (saved) {
              setChecked(null);
              setNotChecked(null);
              setMoved(`“${itemName(reschedulingEvent)}” is now on ${when(start)}.`);
            }
            return saved;
          }}
          saveError={error}
          onClose={() => {
            setRescheduling(null);
            data.clearError();
          }}
          returnFocus={returnFocus}
        />
      )}

      {managingTags && (
        <TagManager
          tags={data.tags}
          counts={tagCounts}
          someShared={events.some((e) => (e.tags?.length ?? 0) > 0)}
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
          onClose={closeSharing}
          returnFocus={returnFocus}
        >
          <ShareEvent
            session={session}
            event={sharingEvent}
            events={events}
            tags={data.tags}
            onShareTags={(names) => data.change(sharingEvent.id, { tags: [...(sharingEvent.tags ?? []), ...names] })}
            onMakeTagsPrivate={async () => {
              // They stay on the item for this person, also those that
              // someone else shared.
              const kept = { add: [], remove: [], create: sharingEvent.tags ?? [] };
              if (!(await data.changeItemTags(sharingEvent.id, kept))) return false;
              return data.change(sharingEvent.id, { tags: undefined });
            }}
            saveError={error}
            onClose={closeSharing}
          />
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
            const state = finished ? "done" : "none";
            const was = stateOf(what);
            const failure = setState(what.eventId, [what.occurrence], state);
            if (!failure) {
              const row = taskKey(editingEvent, editing.occurrenceStart);
              checkedInPanelRef.current = {
                eventId: what.eventId,
                occurrences: [what.occurrence],
                row,
                title: editingEvent.title,
                state,
                was,
                canUndo: true,
              };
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
          under={{
            name: parentName(editingEvent),
            fields: (
              <NestingFields
                event={editingEvent}
                events={events}
                over={over}
                onChange={changeNesting}
                onAdd={(title) => addUnder(editingEvent.id, title)}
              />
            ),
          }}
          onSave={(changes, shown) => saveOpened(editingEvent, changes, shown)}
          onDelete={() => requestDelete(editingEvent, editing.occurrenceStart)}
          onLeave={() => {
            openerIsGoing();
            setEditing(null);
            void removeItem(editingEvent.id, "leave");
          }}
          onShare={() => {
            data.clearError();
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
