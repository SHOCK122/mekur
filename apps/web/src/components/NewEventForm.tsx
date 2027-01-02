import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { EventContent, RecurrenceRule } from "@schedule-app/shared";
import { DeadlineFields } from "./DeadlineFields.js";
import { DueAfterFields } from "./DueAfterFields.js";
import { ModalDialog } from "./ModalDialog.js";
import { TagPicker } from "./TagPicker.js";
import { RecurrenceFields } from "./RecurrenceFields.js";
import { deadlineFromInput, dueAfterFrom, dueAfterFromInput, dueAfterToInput, NO_DEADLINE, type DeadlineInput, type DueAfterInput } from "../lib/deadline.js";
import type { TagDefinition } from "../lib/itemDetails.js";
import { draftChange, NO_TAGS, type TagChange, type TagDraft } from "../lib/tags.js";
import { startingOnChosenDay, validateRepeat } from "../lib/recurrence.js";
import { toLocalInput, fromLocalInput, dateFromLocalInput, validateTimes } from "../lib/datetime.js";

interface NewEventFormProps {
  /** Resolves true when the event was saved, so the form knows to reset. */
  onCreate: (content: EventContent, tags?: TagChange) => Promise<boolean>;
  /** The person's own tags. */
  tags?: TagDefinition[];
  /** Places the new event in the stacking order (fractional rank). */
  nextRank: () => string;
  /** A time picked on the timeline. The same form then opens in a dialog,
   * starting at that time. */
  pickedStart?: Date | null;
  /** The dialog closed, with or without adding an event. */
  onPickedClose?: () => void;
  /** Puts focus back once the dialog is gone. */
  returnFocus?: () => void;
  /** Why the last event wasn't saved, for in the dialog: it covers the
   * place where the page says so. */
  saveError?: string | null;
  /** Shown under the button, about the event added last. */
  children?: ReactNode;
}

/** What is typed so far. The form on the page and the one in the dialog
 * share it, so that nothing typed in one is lost in the other. Each has its
 * own start: one follows the clock, the other is where was clicked. */
interface Draft {
  title: string;
  end: string;
  /** With no end an item is a moment unless this is ticked. */
  continuous: boolean;
  recurrence: RecurrenceRule | undefined;
  deadline: DeadlineInput;
  /** For when it repeats, once it was typed. Until then it is the deadline
   * above, as far from the start. */
  dueAfter?: DueAfterInput;
  tags: TagDraft;
}

const EMPTY: Draft = { title: "", end: "", continuous: false, recurrence: undefined, deadline: NO_DEADLINE, tags: NO_TAGS };
const NONE: TagDefinition[] = [];

/** What became of it: not saved, or saved, and then whether something was
 * typed while that went on. That is for the next one, so it stays. */
type Submitted = "failed" | "saved" | "typing";
type Submit = (content: Omit<EventContent, "rank">, tags: TagChange | null) => Promise<Submitted>;

export function NewEventForm({
  onCreate,
  tags = NONE,
  nextRank,
  pickedStart = null,
  onPickedClose = () => {},
  returnFocus = () => {},
  saveError = null,
  children,
}: NewEventFormProps) {
  const [draft, setDraft] = useState(EMPTY);
  const [start, setStart] = useState(() => toLocalInput(new Date(), true));
  // Until the person edits the start field it follows the clock, so a new
  // event defaults to "right now" rather than to when the page loaded.
  const [startTouched, setStartTouched] = useState(false);
  const [noTime, setNoTime] = useState(false);
  /** The fields that were changed since an item was sent to be saved. */
  const changedRef = useRef(new Set<string>());

  function changeDraft(changes: Partial<Draft>, byPerson = true) {
    if (byPerson) for (const field of Object.keys(changes)) changedRef.current.add(field);
    setDraft((current) => ({ ...current, ...changes }));
  }

  useEffect(() => {
    if (startTouched) return;
    const timer = setInterval(() => setStart(toLocalInput(new Date(), true)), 1000);
    return () => clearInterval(timer);
  }, [startTouched]);

  async function create(...[content, chosen]: Parameters<Submit>): Promise<Submitted> {
    const changed = (changedRef.current = new Set());
    const ranked = { ...content, rank: nextRank() };
    const saved = await (chosen ? onCreate(ranked, chosen) : onCreate(ranked));
    if (!saved) return "failed";
    // Only what was for this item goes.
    setDraft((current) => {
      const kept = Object.entries(current).filter(([field]) => changed.has(field));
      return { ...EMPTY, ...Object.fromEntries(kept) };
    });
    if (!changed.has("start")) {
      setStart(toLocalInput(new Date(), true));
      setStartTouched(false);
    }
    if (!changed.has("noTime")) setNoTime(false);
    return changed.size > 0 ? "typing" : "saved";
  }

  return (
    <>
      <EventForm
        tags={tags}
        draft={draft}
        onDraft={changeDraft}
        noTime={noTime}
        onNoTime={(value) => {
          changedRef.current.add("noTime");
          setNoTime(value);
        }}
        start={start}
        onStart={(value) => {
          changedRef.current.add("start");
          // Once touched, stop tracking the clock -- otherwise the field
          // would overwrite whatever was just typed.
          setStartTouched(true);
          setStart(value);
        }}
        onSubmit={create}
      >
        {children}
      </EventForm>
      {pickedStart && (
        <PickedEventDialog
          key={pickedStart.getTime()}
          pickedStart={pickedStart}
          tags={tags}
          draft={draft}
          onDraft={changeDraft}
          onSubmit={create}
          onClose={onPickedClose}
          returnFocus={returnFocus}
          saveError={saveError}
        />
      )}
    </>
  );
}

interface PickedEventDialogProps {
  pickedStart: Date;
  tags: TagDefinition[];
  draft: Draft;
  onDraft: (changes: Partial<Draft>, byPerson?: boolean) => void;
  onSubmit: Submit;
  onClose: () => void;
  returnFocus: () => void;
  saveError: string | null;
}

function PickedEventDialog({
  pickedStart,
  tags,
  draft,
  onDraft,
  onSubmit,
  onClose,
  returnFocus,
  saveError,
}: PickedEventDialogProps) {
  const [start, setStart] = useState(() => toLocalInput(pickedStart, true));
  const titleRef = useRef<HTMLInputElement>(null);
  const startChangedRef = useRef(false);
  const [said, setSaid] = useState("");
  return (
    <ModalDialog label="New event" initialFocus={titleRef} onClose={onClose} returnFocus={returnFocus}>
      <EventForm
        inDialog
        tags={tags}
        titleRef={titleRef}
        draft={draft}
        onDraft={onDraft}
        start={start}
        // Unchanged, it is exactly the time that was picked: the field
        // can't tell a repeated hour's two passes apart.
        exactStart={start === toLocalInput(pickedStart, true) ? pickedStart : undefined}
        onStart={(value) => {
          startChangedRef.current = true;
          setStart(value);
        }}
        onSubmit={async (content, chosen) => {
          startChangedRef.current = false;
          setSaid("");
          const became = await onSubmit(content, chosen);
          // Closing would put an end to the typing.
          if (became === "typing" || (became === "saved" && startChangedRef.current)) {
            setSaid(`“${content.title}” added. What you typed since is still here.`);
          } else if (became === "saved") onClose();
          return became;
        }}
      >
        <p role="status" className="field-hint">
          {said}
        </p>
        {saveError && (
          <p className="auth-error" role="alert">
            {saveError}
          </p>
        )}
        <button type="button" className="header-link" onClick={onClose}>
          Cancel
        </button>
      </EventForm>
    </ModalDialog>
  );
}

interface EventFormProps {
  tags: TagDefinition[];
  draft: Draft;
  onDraft: (changes: Partial<Draft>, byPerson?: boolean) => void;
  /** Whether it is added as a goal. Only offered with `onNoTime`: a time
   * picked on the timeline is why its dialog is there. */
  noTime?: boolean;
  onNoTime?: (noTime: boolean) => void;
  start: string;
  /** The instant `start` stands for, when that is known more exactly. */
  exactStart?: Date;
  onStart: (value: string) => void;
  onSubmit: Submit;
  titleRef?: React.Ref<HTMLInputElement>;
  inDialog?: boolean;
  children?: ReactNode;
}

function EventForm({
  tags,
  draft,
  onDraft,
  noTime = false,
  onNoTime,
  start,
  exactStart,
  onStart,
  onSubmit,
  titleRef,
  inDialog = false,
  children,
}: EventFormProps) {
  const { title, end, continuous, recurrence } = draft;
  const repeats = !noTime && recurrence !== undefined;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const headingId = useId();
  const startDate = exactStart ?? dateFromLocalInput(start);
  // A weekly repeat starts on one of its days. With no start given, that is
  // counted from now, as on saving.
  const typedStart = (startDate ?? new Date()).toISOString();
  const startsAt = startingOnChosenDay({ startTime: typedStart }, recurrence).startTime;
  const fixed = deadlineFromInput(draft.deadline);
  const kept = recurrence && draft.dueAfter && dueAfterToInput(undefined, recurrence).unit === draft.dueAfter.unit ? draft.dueAfter : null;
  const dueAfter = recurrence && (kept ?? dueAfterToInput(fixed ? dueAfterFrom(fixed, new Date(startsAt), recurrence) : undefined, recurrence));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!title.trim()) return;
    const chosen = draftChange(draft.tags, tags);
    if ("problem" in chosen) {
      setError(chosen.problem);
      return;
    }

    if (noTime) {
      setBusy(true);
      await onSubmit({ title: title.trim(), ...(fixed && { deadline: fixed }) }, chosen.change);
      setBusy(false);
      return;
    }

    // An event needs only a title: it starts now unless told otherwise,
    // and with no end is a moment, or continuous if asked.
    const typed = { startTime: (startDate ?? new Date()).toISOString(), endTime: fromLocalInput(end) };
    const { startTime, endTime } = startingOnChosenDay(typed, recurrence);
    const invalid = validateTimes(startTime, endTime) ?? validateRepeat(startTime, recurrence);
    if (invalid) {
      setError(invalid);
      return;
    }

    const due = repeats && dueAfter ? dueAfterFromInput(dueAfter) : undefined;
    if (typeof due === "string") {
      setError(due);
      return;
    }

    setBusy(true);
    await onSubmit({
      title: title.trim(),
      startTime,
      endTime,
      ...(!endTime && continuous ? { continuous: true } : {}),
      recurrence,
      ...(due && { dueAfter: due }),
      ...(!repeats && fixed && { deadline: fixed }),
    }, chosen.change);
    setBusy(false);
  }

  const startField = (
    <input
      type="datetime-local"
      step={1}
      value={start}
      onChange={(e) => onStart(e.target.value)}
      aria-label="Start time"
    />
  );
  const endField = (
    <input
      type="datetime-local"
      step={1}
      value={end}
      onChange={(e) => onDraft({ end: e.target.value })}
      aria-label="End time (optional)"
    />
  );

  return (
    <form
      onSubmit={handleSubmit}
      className={inDialog ? "event-form event-form-dialog" : "event-form"}
      {...(inDialog ? { "aria-labelledby": headingId } : { "aria-label": "New event" })}
    >
      {inDialog && <h2 id={headingId}>New event</h2>}
      <input
        ref={titleRef}
        placeholder="Event title"
        aria-label="Event title"
        value={title}
        onChange={(e) => onDraft({ title: e.target.value })}
        required
      />
      {onNoTime && (
        <label className="checkbox-label no-time">
          <input type="checkbox" checked={noTime} onChange={(e) => onNoTime(e.target.checked)} />
          <span>
            No time <span className="field-hint">(a goal, below today’s list)</span>
          </span>
        </label>
      )}
      {onNoTime && (
        <div role="status" className="field-hint">
          {noTime && (end || recurrence || continuous) && (
            <p>A goal has no end or repeat. Those you chose won’t be saved.</p>
          )}
        </div>
      )}

      {noTime ? null : inDialog ? (
        // One under the other, with visible names: side by side, a phone
        // cuts off the time that was just picked.
        <>
          <div className="inline-label">
            <span aria-hidden="true">Start time</span>
            {startField}
          </div>
          <div className="inline-label">
            <span aria-hidden="true">End time (optional)</span>
            {endField}
          </div>
        </>
      ) : (
        <div className="event-form-row">
          {startField}
          {endField}
        </div>
      )}

      {!noTime && !start && <p className="field-hint">With no start, it starts now.</p>}

      {!noTime && !end && (
        <label className="checkbox-label">
          <input type="checkbox" checked={continuous} onChange={(e) => onDraft({ continuous: e.target.checked })} />
          <span>
            Continuous <span className="field-hint">(runs on instead of being a moment)</span>
          </span>
        </label>
      )}

      {!noTime && (
        <RecurrenceFields
          value={recurrence}
          onChange={(next, followed) => onDraft({ recurrence: next }, !followed)}
          start={startDate}
          movedStart={startsAt !== typedStart ? startsAt : undefined}
          hasEnd={Boolean(end)}
        />
      )}

      {repeats && dueAfter ? (
        <DueAfterFields
          value={dueAfter}
          onChange={(next) => onDraft({ dueAfter: next })}
          start={new Date(startsAt)}
          timeZone={recurrence.tzid}
        />
      ) : (
        <DeadlineFields value={draft.deadline} onChange={(next) => onDraft({ deadline: next })} />
      )}

      <TagPicker tags={tags} value={draft.tags} onChange={(next) => onDraft({ tags: next })} />

      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}

      {/* aria-disabled: a natively disabled button loses focus. */}
      <button type="submit" aria-disabled={busy}>
        {busy ? "Adding…" : noTime ? "Add goal" : "Add event"}
      </button>

      {children}
    </form>
  );
}
