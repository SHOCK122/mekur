import { useEffect, useRef, useState } from "react";
import { MAX_OCCURRENCE_OVERRIDES, START_FIELDS, type EventContent, type RecurrenceRule } from "@schedule-app/shared";
import { mayCheckOff, VIEW_ONLY } from "../lib/checkoffs.js";
import {
  deadlineFromInput,
  deadlineOf,
  deadlineText,
  deadlineToInput,
  dueAfterFrom,
  dueAfterFromInput,
  dueAfterText,
  dueAfterToInput,
  type DeadlineInput,
  type DueAfterInput,
} from "../lib/deadline.js";
import { hasStart } from "../lib/eventContent.js";
import type { DecryptedEvent } from "../lib/events.js";
import { DeadlineFields } from "./DeadlineFields.js";
import { DueAfterFields } from "./DueAfterFields.js";
import { ModalDialog } from "./ModalDialog.js";
import { RecurrenceFields } from "./RecurrenceFields.js";
import { FoldedPart } from "./FoldedPart.js";
import { TagPicker } from "./TagPicker.js";
import type { TagDefinition } from "../lib/itemDetails.js";
import { draftChange, NO_TAGS, type TagChange } from "../lib/tags.js";
import {
  activeOverrides,
  describeRecurrence,
  exceptionsFollowingStart,
  findOverride,
  sameWeekdays,
  startingOnChosenDay,
  startingOnNewDays,
  validateRepeat,
  withOverride,
  withoutOverride,
  withoutSkippedOccurrence,
} from "../lib/recurrence.js";
import { hasExtraTimes, movingStart, timesPerDay } from "../lib/seriesTimes.js";
import { toLocalInput, fromLocalInput, dateFromLocalInput, validateTimes } from "../lib/datetime.js";

interface EventEditPanelProps {
  event: DecryptedEvent;
  /** Where on screen the event's modal sits, so the panel can visibly grow
   * out of it rather than appearing from nowhere. */
  origin?: { left: number; top: number; width: number; height: number } | null;
  /** The occurrence that was opened, by the start the series gives it.
   * With it, a repeating event offers to change just that occurrence. */
  occurrence?: Date;
  /** Given only what was changed, and the event as the panel shows it: as it
   * was when it opened, with what was saved since. Resolves true once saved. */
  onSave: (changes: Partial<EventContent>, shown: DecryptedEvent) => Promise<boolean>;
  /** The person's own tags. */
  tags?: TagDefinition[];
  /** Saves which of them this has. They aren't part of the event, so this
   * needs no permission to edit it. */
  onSaveTags?: (change: TagChange) => Promise<boolean>;
  /** What it is under, and the fields to change that. */
  under?: { name: string | null; fields: React.ReactNode };
  /** Whether it is checked off. */
  done?: boolean;
  /** Checks it off, or undoes that. Returns why it couldn't, or null. */
  onDone?: (done: boolean) => string | null;
  /** Delete for everyone. Only offered with an edit capability. */
  onDelete: () => void;
  /** Remove from this schedule only. Offered when the event is view-only. */
  onLeave: () => void;
  onShare: () => void;
  onClose: () => void;
  /** Runs once the panel is gone, to put focus back where it was. */
  returnFocus: () => void;
  /** A save failure reported by the owner, shown here because the panel
   * covers wherever else it would appear. */
  saveError?: string | null;
}

const ANIMATION_MS = 180;
const NONE: TagDefinition[] = [];
const listed = new Intl.ListFormat("en", { type: "conjunction" });
const counted = (n: number, what: string) => `${n} ${what} date${n === 1 ? "" : "s"}`;

/** What an item loses along with its start, in words. */
function lostWithStart(event: DecryptedEvent, moves: number): string {
  const skips = event.recurrence ? (event.skippedOccurrences?.length ?? 0) : 0;
  return listed.format([
    "start",
    ...(event.endTime ? ["end"] : event.continuous ? ["“Continuous” setting"] : []),
    ...(event.recurrence ? ["repeat"] : []),
    ...(skips ? [counted(skips, "skipped")] : []),
    ...(moves ? [counted(moves, "moved")] : []),
  ]);
}

const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function EventEditPanel({
  event,
  origin,
  occurrence,
  onSave,
  tags = NONE,
  onSaveTags = async () => true,
  under,
  done = false,
  onDone = () => null,
  onDelete,
  onLeave,
  onShare,
  onClose,
  returnFocus,
  saveError,
}: EventEditPanelProps) {
  const readOnly = !event.canEdit;
  // What the fields started from. `event` can be read again while the panel
  // is open; what counts as changed here is what differs from this.
  const [opened] = useState(event);
  // The same, with what was saved from here while the panel stayed open:
  // that isn't another device's change.
  const shownRef = useRef(event);
  const [title, setTitle] = useState(event.title ?? "");
  // The inputs show minutes, but stored times can carry seconds (new events
  // default to "now" to the second). Remember what the fields started as so
  // an untouched field saves the original instant: rounding it would shift
  // a recurring series, and its skipped occurrences would stop matching.
  const [initialStart] = useState(() => (event.startTime ? toLocalInput(new Date(event.startTime)) : ""));
  const [initialEnd] = useState(() => (event.endTime ? toLocalInput(new Date(event.endTime)) : ""));
  const [start, setStart] = useState(initialStart);
  /** What was chosen here about being done. Until something is, the panel
   * follows what happens elsewhere, and changes nothing about it. */
  const [chosenDone, setChosenDone] = useState<boolean | null>(null);
  // Without a start the item is a goal. The fields that need one are hidden
  // then, but keep what is in them until it is saved.
  const timed = hasStart(event) ? event : null;
  const [noTime, setNoTime] = useState(!timed);
  const [end, setEnd] = useState(initialEnd);
  const [important, setImportant] = useState(Boolean(event.important));
  // With no end an item is a moment unless it is continuous.
  const [continuous, setContinuous] = useState(Boolean(event.continuous));
  const [recurrence, setRecurrence] = useState<RecurrenceRule | undefined>(event.recurrence);
  const [initialDeadline] = useState(() => deadlineToInput(event.deadline));
  const [typedDeadline, setDeadline] = useState<DeadlineInput | null>(null);
  const [typedDueAfter, setDueAfter] = useState<DueAfterInput | null>(null);
  const repeats = !noTime && recurrence !== undefined;
  const [tagDraft, setTagDraft] = useState({ ...NO_TAGS, chosen: event.privateDetails?.tags ?? [] });
  // They can be saved while the rest isn't, and the panel then stays open.
  const savedTagsRef = useRef(tagDraft);
  // The moves that apply. Decrypted content is untrusted, and moves left
  // behind by a change to the series no longer apply: neither is shown,
  // and saving a move drops them.
  const moved = timed ? activeOverrides(timed) : [];

  // Changing one occurrence of a series moves it (an override) and leaves
  // the rest; only its times can differ. Offered for an occurrence of a
  // series this account can edit.
  const canMoveOne = !readOnly && Boolean(timed?.recurrence) && occurrence !== undefined;
  const [scope, setScope] = useState<"series" | "occurrence">("series");
  const onlyThisOne = canMoveOne && scope === "occurrence";
  // Where the opened occurrence is now, and where the series alone would
  // put it. Untouched fields save these exact instants, as above.
  const [occurrenceTimes] = useState(() => {
    if (!occurrence || !timed) return null;
    const seriesEnd = timed.endTime
      ? new Date(occurrence.getTime() + new Date(timed.endTime).getTime() - new Date(timed.startTime).getTime())
      : null;
    const series = { startTime: occurrence.toISOString(), endTime: seriesEnd?.toISOString() };
    const override = findOverride(moved, occurrence);
    return { series, current: override ? { startTime: override.startTime, endTime: override.endTime } : series };
  });
  /** Of something that repeats: that of the occurrence that was opened. */
  const shownDeadline = deadlineOf(event, occurrenceTimes ? new Date(occurrenceTimes.current.startTime) : undefined);
  const [initialOccurrenceStart] = useState(() =>
    occurrenceTimes ? toLocalInput(new Date(occurrenceTimes.current.startTime)) : ""
  );
  const [initialOccurrenceEnd] = useState(() =>
    occurrenceTimes?.current.endTime ? toLocalInput(new Date(occurrenceTimes.current.endTime)) : ""
  );
  const [occurrenceStart, setOccurrenceStart] = useState(initialOccurrenceStart);
  const [occurrenceEnd, setOccurrenceEnd] = useState(initialOccurrenceEnd);
  // What the repeat patterns are derived from; untouched, the exact start.
  const startDate = timed && start === initialStart ? new Date(timed.startTime) : dateFromLocalInput(start);
  // A weekly repeat starts on one of its days. Only once the start or the
  // days are changed: opening an event moves nothing.
  const onChosenDay = <T extends { startTime: string; endTime?: string }>(times: T): T => {
    if (start !== initialStart || !hasStart(opened)) return startingOnChosenDay(times, recurrence);
    const before = opened.recurrence;
    if (recurrence === before || sameWeekdays(before, recurrence, new Date(opened.startTime))) return times;
    return startingOnNewDays(times, before, recurrence);
  };
  const typedStart = startDate?.toISOString();
  const startsAt = typedStart && onChosenDay({ startTime: typedStart }).startTime;
  /** The whole series, when a new start is typed for one with several times
   * of day: that moves only the start's time, or all of them to another day,
   * and another time may have to become the start. */
  const withNewStart = (times: { startTime: string; endTime?: string }) =>
    start !== initialStart && timed && recurrence?.extraTimes && hasExtraTimes(timed)
      ? movingStart(timed, times, recurrence)
      : null;
  // A deadline that wasn't typed stays as far from the start when the item
  // begins to repeat, or no longer does.
  const firstStart = new Date(startsAt || opened.startTime || Date.now());
  const deadline =
    typedDeadline ??
    (opened.recurrence && !recurrence ? deadlineToInput(deadlineOf(opened, firstStart)) : initialDeadline);
  const dueAfter =
    recurrence &&
    (typedDueAfter?.unit === dueAfterToInput(undefined, recurrence).unit
      ? typedDueAfter
      : dueAfterToInput(
          opened.dueAfter ?? (deadlineFromInput(deadline) ? dueAfterFrom(deadlineFromInput(deadline)!, firstStart, recurrence) : undefined),
          recurrence
        ));
  const newTimes = startsAt ? withNewStart({ startTime: startsAt }) : null;
  const meetsOther = timed && newTimes !== null && timesPerDay({ ...timed, ...newTimes }) < timesPerDay(timed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Drives both the opening and closing animation; closing waits for it to
  // finish so the panel visibly collapses back rather than vanishing.
  const [open, setOpen] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setOpen(true));
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(closeTimer.current);
    };
  }, []);

  function requestClose() {
    setOpen(false);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(onClose, ANIMATION_MS);
  }

  /** Whether what was opened stays one thing to check off: not when this
   * makes it repeat, or no longer. */
  const canCheck =
    mayCheckOff(event, occurrence) === true &&
    (onlyThisOne || (!noTime && recurrence !== undefined) === Boolean(opened.recurrence));

  /** Saves whether it is done, which isn't part of the event, and closes. */
  function finish() {
    const failure = chosenDone !== null && chosenDone !== done && canCheck ? onDone(chosenDone) : null;
    if (failure) setError(failure);
    else requestClose();
  }

  async function save(changes: Partial<EventContent>, closeAfter: boolean) {
    setBusy(true);
    const saved = await onSave(changes, shownRef.current);
    if (saved) shownRef.current = { ...shownRef.current, ...changes };
    setBusy(false);
    if (saved && closeAfter) finish();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (onlyThisOne && occurrence && occurrenceTimes) {
      await saveOccurrence(occurrence, occurrenceTimes);
      return;
    }
    if (readOnly) {
      if (await saveTags()) finish();
      return;
    }
    if (!title.trim()) {
      setError("Give the event a title.");
      return;
    }
    const due = repeats && dueAfter ? dueAfterFromInput(dueAfter) : undefined;
    if (typeof due === "string") {
      setError(due);
      return;
    }
    if (noTime) {
      await saveChanges({ ...changedApartFromTimes(), ...(hasStart(opened) ? withoutStart() : {}) });
      return;
    }
    // Another device may have removed the start since.
    const typedStartTime = start === initialStart ? (event.startTime ?? opened.startTime) : fromLocalInput(start);
    if (!typedStartTime) {
      setError("Choose a start, or “No time”.");
      return;
    }
    const typedEndTime = end === initialEnd ? event.endTime : fromLocalInput(end);
    const { startTime, endTime } = typedStartTime
      ? onChosenDay({ startTime: typedStartTime, endTime: typedEndTime })
      : { startTime: undefined, endTime: typedEndTime };
    // Skips and moves follow a moved start, and a repeat that gains its
    // time zone, where the rule allows it.
    const series = startTime ? withNewStart({ startTime, endTime }) : null;
    const nextRecurrence = series ? series.recurrence : recurrence;
    const repeatChanged = JSON.stringify(nextRecurrence) !== JSON.stringify(opened.recurrence);
    const { startTime: seriesStart = startTime, endTime: seriesEnd = endTime, recurrence: _rule, ...carried } = series ?? {};
    const exceptions: Pick<EventContent, "skippedOccurrences" | "occurrenceOverrides"> = series
      ? carried
      : timed && startTime && (start !== initialStart || repeatChanged)
        ? exceptionsFollowingStart(timed, startTime, recurrence)
        : {};
    const skips = exceptions.skippedOccurrences ?? event.skippedOccurrences;
    const invalid =
      validateTimes(startTime, endTime) ?? (seriesStart ? validateRepeat(seriesStart, nextRecurrence, skips) : null);
    if (invalid) {
      setError(invalid);
      return;
    }
    // Only what was changed is saved: another device may have changed the
    // rest. Clearing the end makes the event a moment (or continuous, if
    // ticked) rather than being an error; with an end, "continuous" no
    // longer applies and is dropped. Clearing the repeat makes it a
    // one-off.
    const changes = changedApartFromTimes();
    if (start !== initialStart) {
      changes.startTime = seriesStart;
      if (series) {
        if (seriesEnd !== opened.endTime) changes.endTime = seriesEnd;
      } else if (end !== initialEnd || (startTime !== typedStartTime && endTime)) changes.endTime = endTime;
    } else if (end !== initialEnd) {
      // If new days move the start, that wasn't typed here. Saving moves the
      // times that are stored by then (see mergeChanges).
      changes.endTime = typedEndTime;
    }
    Object.assign(changes, exceptions);
    const runsOn = !endTime && continuous;
    if (runsOn !== Boolean(opened.continuous)) changes.continuous = runsOn ? true : undefined;
    if (repeatChanged) changes.recurrence = nextRecurrence;
    await saveChanges(changes);
  }

  function changedApartFromTimes(): Partial<EventContent> {
    // As with times, one that wasn't touched here stays exactly as it was.
    const touched = deadline.date !== initialDeadline.date || deadline.time !== initialDeadline.time;
    const nextDeadline = repeats ? undefined : touched ? deadlineFromInput(deadline) : opened.deadline;
    const due = repeats && dueAfter ? dueAfterFromInput(dueAfter) : undefined;
    const nextDue = typeof due === "string" ? opened.dueAfter : due;
    return {
      ...(JSON.stringify(nextDue) !== JSON.stringify(opened.dueAfter) ? { dueAfter: nextDue } : {}),
      ...(nextDeadline !== opened.deadline ? { deadline: nextDeadline } : {}),
      ...(title !== (opened.title ?? "") ? { title: title.trim() } : {}),
      ...(important !== Boolean(opened.important) ? { important } : {}),
    };
  }

  /** The start goes, and everything that needs one. */
  function withoutStart(): Partial<EventContent> {
    const has = START_FIELDS.filter((field) => shownRef.current[field] !== undefined);
    return { startTime: undefined, ...Object.fromEntries(has.map((field) => [field, undefined])) };
  }

  /** Whether there was nothing to save, or it was saved. */
  async function saveTags(): Promise<boolean> {
    const chosen = draftChange(tagDraft, tags, savedTagsRef.current);
    if ("problem" in chosen) {
      setError(chosen.problem);
      return false;
    }
    if (!chosen.change) return true;
    setBusy(true);
    const saved = await onSaveTags(chosen.change);
    if (saved) {
      savedTagsRef.current = chosen.draft;
      setTagDraft(chosen.draft);
    }
    setBusy(false);
    return saved;
  }

  async function saveChanges(changes: Partial<EventContent>) {
    // First, because saving them again after the event couldn't be saved
    // changes nothing.
    if (!(await saveTags())) return;
    if (Object.keys(changes).length === 0) {
      finish();
      return;
    }
    await save(changes, true);
  }

  async function saveOccurrence(
    which: Date,
    times: { series: { startTime: string; endTime?: string }; current: { startTime: string; endTime?: string } }
  ) {
    const startTime =
      occurrenceStart === initialOccurrenceStart ? times.current.startTime : fromLocalInput(occurrenceStart);
    const endTime = occurrenceEnd === initialOccurrenceEnd ? times.current.endTime : fromLocalInput(occurrenceEnd);
    const invalid = validateTimes(startTime, endTime);
    if (invalid || startTime === undefined) {
      setError(invalid);
      return;
    }
    // Moved back to exactly where the series has it, it is no longer moved.
    const sameInstant = (a?: string, b?: string) =>
      a === undefined || b === undefined ? a === b : new Date(a).getTime() === new Date(b).getTime();
    const backInPlace =
      sameInstant(startTime, times.series.startTime) && sameInstant(endTime, times.series.endTime);
    const occurrenceOverrides = backInPlace
      ? withoutOverride(moved, which)
      : withOverride(moved, which, { startTime, endTime });
    if (occurrenceOverrides.length > MAX_OCCURRENCE_OVERRIDES) {
      setError(`At most ${MAX_OCCURRENCE_OVERRIDES} occurrences can be moved. Put some back first.`);
      return;
    }
    await save({ occurrenceOverrides }, true);
  }

  // Without a repeat, a skip left from before means nothing.
  const skipped = event.recurrence && !noTime ? (event.skippedOccurrences ?? []) : [];

  // Animate outward from where the event sits, so it's obvious which one
  // is being edited without pinning the panel to the timeline.
  const originStyle = origin
    ? ({
        "--origin-x": `${origin.left + origin.width / 2}px`,
        "--origin-y": `${origin.top + origin.height / 2}px`,
      } as React.CSSProperties)
    : undefined;

  return (
    <ModalDialog
      label={`${readOnly ? "View" : "Edit"} ${event.title || "untitled event"}`}
      className={`edit-overlay${open ? " edit-overlay-open" : ""}`}
      style={originStyle}
      // The title can't take focus when it's view-only; the first control
      // that can keeps it then.
      initialFocus={titleRef}
      onClose={onClose}
      onEscape={requestClose}
      onBackdropClick={requestClose}
      returnFocus={returnFocus}
    >
      <div className={`edit-panel${open ? " edit-panel-open" : ""}`}>
        <form onSubmit={handleSubmit} className="edit-form">
          {readOnly && (
            <p className="field-hint">
              Shared with you to view. You can&rsquo;t change it, but you can remove it
              from your schedule.
            </p>
          )}

          {canMoveOne && (
            <fieldset className="edit-scope">
              <legend>Change</legend>
              <label className="checkbox-label">
                <input
                  type="radio"
                  name="edit-scope"
                  checked={scope === "series"}
                  onChange={() => setScope("series")}
                />
                Every occurrence
              </label>
              <label className="checkbox-label">
                <input
                  type="radio"
                  name="edit-scope"
                  checked={scope === "occurrence"}
                  onChange={() => setScope("occurrence")}
                />
                Only this one ({formatDate.format(occurrence)})
              </label>
            </fieldset>
          )}

          {readOnly && mayCheckOff(event, occurrence) !== null && (
            <p className="field-hint">
              {done && "Done. "}
              {VIEW_ONLY}
            </p>
          )}

          <fieldset disabled={readOnly} className="edit-fields">
            <label>
              Title
              <input
                ref={titleRef}
                // Shows the series' own title while it can't be changed, so
                // an unsaved edit doesn't look as if it will be saved.
                value={onlyThisOne ? event.title : title}
                disabled={onlyThisOne}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>

            {onlyThisOne ? (
              <>
                <p className="field-hint">
                  Only this occurrence&rsquo;s times change. Everything else belongs to the series.
                </p>
                <label>
                  Starts
                  <input
                    type="datetime-local"
                    value={occurrenceStart}
                    onChange={(e) => setOccurrenceStart(e.target.value)}
                  />
                </label>
                <label>
                  Ends{" "}
                  <span className="field-hint">
                    (optional; with none it&rsquo;s {event.continuous ? "continuous" : "a moment"})
                  </span>
                  <input
                    type="datetime-local"
                    value={occurrenceEnd}
                    onChange={(e) => setOccurrenceEnd(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <>
                {readOnly ? (
                  noTime && <p>No time</p>
                ) : (
                  <label className="checkbox-label no-time">
                    <input
                      type="checkbox"
                      checked={noTime}
                      onChange={(e) => {
                        setNoTime(e.target.checked);
                        if (!start) setStart(toLocalInput(new Date()));
                      }}
                    />
                    <span>
                      No time <span className="field-hint">(a goal, below today’s list)</span>
                    </span>
                  </label>
                )}
                {!readOnly && (
                  <div role="status" className="field-hint">
                    {timed && noTime && <p>Saving removes its {lostWithStart(event, moved.length)}.</p>}
                    {!hasStart(opened) && !noTime && <p>Saving puts it on the timeline.</p>}
                  </div>
                )}
              </>
            )}
            {!onlyThisOne && !noTime && (
              <>
                <label>
                  Starts
                  <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
                </label>
                {/* There before it has anything to say, so that it is announced. */}
                {timed && hasExtraTimes(timed) && (
                  <div role="status" className="field-hint">
                    {meetsOther && <p>It already repeats at this time. The two become one.</p>}
                  </div>
                )}

                <label>
                  Ends <span className="field-hint">(optional)</span>
                  <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
                </label>

                {!end && (
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={continuous}
                      onChange={(e) => setContinuous(e.target.checked)}
                    />
                    <span>
                      Continuous <span className="field-hint">(runs on instead of being a moment)</span>
                    </span>
                  </label>
                )}
              </>
            )}

            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={onlyThisOne ? Boolean(event.important) : important}
                disabled={onlyThisOne}
                onChange={(e) => setImportant(e.target.checked)}
              />
              Mark as important
            </label>

            {canCheck && (
              <label className="checkbox-label no-time">
                <input type="checkbox" checked={chosenDone ?? done} onChange={(e) => setChosenDone(e.target.checked)} />
                {opened.recurrence && occurrenceTimes
                  ? `Done on ${formatDate.format(new Date(occurrenceTimes.current.startTime))}`
                  : "Done"}
              </label>
            )}

            {readOnly ? (
              timed?.recurrence && (
                <p className="event-recurrence">
                  {describeRecurrence(timed.recurrence, new Date(timed.startTime))}
                </p>
              )
            ) : (
              !onlyThisOne &&
              !noTime && (
                <RecurrenceFields
                  value={recurrence}
                  onChange={setRecurrence}
                  start={startDate}
                  movedStart={startsAt !== typedStart ? startsAt : undefined}
                  hasEnd={Boolean(end)}
                />
              )
            )}

            {readOnly
              ? (shownDeadline || event.dueAfter) && (
                  <p>Due {shownDeadline ? deadlineText(shownDeadline) : dueAfterText(event.dueAfter!)}</p>
                )
              : !onlyThisOne &&
                (repeats && dueAfter ? (
                  <DueAfterFields value={dueAfter} onChange={setDueAfter} start={firstStart} timeZone={recurrence.tzid} />
                ) : (
                  <DeadlineFields value={deadline} onChange={setDeadline} />
                ))}
            {onlyThisOne && shownDeadline && <p>Due {deadlineText(shownDeadline)}</p>}
          </fieldset>

          {!onlyThisOne && (
            <TagPicker
              tags={tags}
              value={tagDraft}
              onChange={setTagDraft}
              shared={event.tags}
              canShare={!readOnly}
            />
          )}

          {!onlyThisOne && under && (
            <FoldedPart label={under.name ? "Under" : "Put under another item"} summary={under.name}>
              {under.fields}
            </FoldedPart>
          )}

          {moved.length > 0 && !noTime && (
            <section className="skipped-occurrences" aria-label="Moved occurrences">
              <h3>Moved</h3>
              <ul>
                {moved.map((override) => {
                  const from = formatDate.format(new Date(override.occurrence));
                  const to = formatDate.format(new Date(override.startTime));
                  return (
                    <li key={override.occurrence}>
                      <span>
                        {from} &rarr; {to}
                      </span>
                      {!readOnly && (
                        <button
                          type="button"
                          className="header-link"
                          disabled={busy}
                          onClick={() =>
                            save(
                              {
                                occurrenceOverrides: withoutOverride(moved, new Date(override.occurrence)),
                              },
                              false
                            )
                          }
                          aria-label={`Put ${from} back`}
                        >
                          Put back
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {skipped.length > 0 && (
            <section className="skipped-occurrences" aria-label="Skipped occurrences">
              <h3>Skipped</h3>
              <ul>
                {skipped.map((iso) => (
                  <li key={iso}>
                    <span>{formatDate.format(new Date(iso))}</span>
                    {!readOnly && (
                      <button
                        type="button"
                        className="header-link"
                        disabled={busy}
                        onClick={() =>
                          save(
                            { skippedOccurrences: withoutSkippedOccurrence(skipped, new Date(iso)) },
                            false
                          )
                        }
                        aria-label={`Restore ${formatDate.format(new Date(iso))}`}
                      >
                        Restore
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(error ?? saveError) && (
            <p className="auth-error" role="alert">
              {error ?? saveError}
            </p>
          )}

          <div className="edit-actions">
            {/* aria-disabled: a natively disabled button loses focus. */}
            <button type="submit" aria-disabled={busy}>
              {busy ? "Saving…" : readOnly ? "Save tags" : "Save"}
            </button>
            <button type="button" className="header-link" onClick={requestClose}>
              {readOnly ? "Close" : "Cancel"}
            </button>
            {!readOnly && (
              <button type="button" className="header-link" onClick={onShare}>
                Share
              </button>
            )}
            {readOnly ? (
              <button type="button" className="edit-delete" onClick={onLeave}>
                Remove from my schedule
              </button>
            ) : (
              <button type="button" className="edit-delete" onClick={onDelete}>
                Delete
              </button>
            )}
          </div>
        </form>
      </div>
    </ModalDialog>
  );
}
