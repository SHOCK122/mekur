import { useEffect, useState, type ReactNode } from "react";
import type { EventContent, RecurrenceRule } from "@schedule-app/shared";
import { RecurrenceFields } from "./RecurrenceFields.js";
import { startingOnChosenDay, validateRepeat } from "../lib/recurrence.js";
import { toLocalInput, fromLocalInput, dateFromLocalInput, validateTimes } from "../lib/datetime.js";

interface NewEventFormProps {
  /** Resolves true when the event was saved, so the form knows to reset. */
  onCreate: (content: EventContent) => Promise<boolean>;
  /** Places the new event in the stacking order (fractional rank). */
  nextRank: () => string;
  /** Shown under the button, about the event added last. */
  children?: ReactNode;
}

export function NewEventForm({ onCreate, nextRank, children }: NewEventFormProps) {
  const [title, setTitle] = useState("");
  const [start, setStart] = useState(() => toLocalInput(new Date(), true));
  // Until the person edits the start field it follows the clock, so a new
  // event defaults to "right now" rather than to when the page loaded.
  const [startTouched, setStartTouched] = useState(false);
  const [end, setEnd] = useState("");
  // With no end an item is a moment unless this is ticked.
  const [continuous, setContinuous] = useState(false);
  const [recurrence, setRecurrence] = useState<RecurrenceRule | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (startTouched) return;
    const timer = setInterval(() => setStart(toLocalInput(new Date(), true)), 1000);
    return () => clearInterval(timer);
  }, [startTouched]);

  function reset() {
    setTitle("");
    setStart(toLocalInput(new Date(), true));
    setStartTouched(false);
    setEnd("");
    setContinuous(false);
    setRecurrence(undefined);
  }

  const startDate = dateFromLocalInput(start);
  // A weekly repeat starts on one of its days. With no start given, that is
  // counted from now, as on saving.
  const typedStart = (startDate ?? new Date()).toISOString();
  const startsAt = startingOnChosenDay({ startTime: typedStart }, recurrence).startTime;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!title.trim()) return;

    // An event needs only a title: it starts now unless told otherwise,
    // and with no end is a moment, or continuous if asked.
    const typed = { startTime: fromLocalInput(start) ?? new Date().toISOString(), endTime: fromLocalInput(end) };
    const { startTime, endTime } = startingOnChosenDay(typed, recurrence);
    const invalid = validateTimes(startTime, endTime) ?? validateRepeat(startTime, recurrence);
    if (invalid) {
      setError(invalid);
      return;
    }

    setBusy(true);
    const saved = await onCreate({
      title: title.trim(),
      startTime,
      endTime,
      ...(!endTime && continuous ? { continuous: true } : {}),
      recurrence,
      rank: nextRank(),
    });
    setBusy(false);
    if (saved) reset();
  }

  return (
    <form onSubmit={handleSubmit} className="event-form" aria-label="New event">
      <input
        placeholder="Event title"
        aria-label="Event title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        required
      />
      <div className="event-form-row">
        <input
          type="datetime-local"
          step={1}
          value={start}
          onChange={(e) => {
            // Once touched, stop tracking the clock -- otherwise the field
            // would overwrite whatever was just typed.
            setStartTouched(true);
            setStart(e.target.value);
          }}
          aria-label="Start time"
        />
        <input
          type="datetime-local"
          step={1}
          value={end}
          onChange={(e) => setEnd(e.target.value)}
          aria-label="End time (optional)"
        />
      </div>

      {!end && (
        <label className="checkbox-label">
          <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} />
          Continuous <span className="field-hint">(runs on instead of being a moment)</span>
        </label>
      )}

      <RecurrenceFields
        value={recurrence}
        onChange={setRecurrence}
        start={startDate}
        movedStart={startsAt !== typedStart ? startsAt : undefined}
        hasEnd={Boolean(end)}
      />

      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}

      {/* aria-disabled: a natively disabled button loses focus. */}
      <button type="submit" aria-disabled={busy}>
        {busy ? "Adding…" : "Add event"}
      </button>

      {children}
    </form>
  );
}
