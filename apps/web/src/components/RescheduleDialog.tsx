import { useId, useRef, useState } from "react";
import { MAX_OCCURRENCE_OVERRIDES, type EventContent } from "@schedule-app/shared";
import { dateFromLocalInput, toLocalInput } from "../lib/datetime.js";
import type { ScheduledEvent } from "../lib/events.js";
import { applyTimelineChange, changedFields, occurrenceTimes } from "../lib/timelineInteraction.js";
import { ModalDialog } from "./ModalDialog.js";

interface RescheduleDialogProps {
  event: ScheduledEvent;
  /** Which occurrence, by the start the series gives it. */
  recurrenceId: Date;
  /** Resolves to whether it was saved. If not, `saveError` says why. */
  onSave: (changes: Partial<EventContent>, start: Date) => Promise<boolean>;
  saveError: string | null;
  onClose: () => void;
  returnFocus: () => void;
}

/** The same time today or, if that has passed, tomorrow. */
function nextTime(start: Date): Date {
  const now = new Date();
  const on = (days: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, start.getHours(), start.getMinutes());
  return on(0) > now ? on(0) : on(1);
}

/** Gives something another time. It lasts as long as before. Of what repeats,
 * only this occurrence goes. */
export function RescheduleDialog({ event, recurrenceId, onSave, saveError, onClose, returnFocus }: RescheduleDialogProps) {
  const headingId = useId();
  const hintId = useId();
  const occurrence = event.recurrence ? recurrenceId : null;
  const [times] = useState(() =>
    occurrence ? occurrenceTimes(event, occurrence) : { startTime: event.startTime, endTime: event.endTime }
  );
  const [start, setStart] = useState(() => toLocalInput(nextTime(new Date(times.startTime))));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const name = event.title?.trim() || "Untitled event";

  const from = dateFromLocalInput(start);
  const lasts = times.endTime === undefined ? null : new Date(times.endTime).getTime() - new Date(times.startTime).getTime();
  const end = from && lasts !== null ? new Date(from.getTime() + lasts) : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setProblem(null);
    if (!from) {
      setProblem("Choose a day and a time.");
      fieldRef.current?.focus();
      return;
    }
    const change = { startTime: from.toISOString(), endTime: end?.toISOString() };
    const next = applyTimelineChange(event, change, occurrence);
    if ((next.occurrenceOverrides?.length ?? 0) > MAX_OCCURRENCE_OVERRIDES) {
      setProblem(`At most ${MAX_OCCURRENCE_OVERRIDES} occurrences can be moved. Put some back first.`);
      return;
    }
    setBusy(true);
    const saved = await onSave(changedFields(event, next), from);
    setBusy(false);
    if (saved) onClose();
  }

  const failure = problem ?? saveError;
  return (
    <ModalDialog label={`Reschedule ${name}`} initialFocus={fieldRef} onClose={onClose} returnFocus={returnFocus}>
      <form className="reschedule" onSubmit={save} aria-labelledby={headingId} noValidate>
        <h2 id={headingId}>Reschedule {name}</h2>
        <label>
          New start
          <input
            ref={fieldRef}
            type="datetime-local"
            value={start}
            aria-describedby={hintId}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <p id={hintId} className="field-hint">
          {end && `Until ${end.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}. `}
          {occurrence && "Only this one moves."}
        </p>
        {failure && (
          <p className="auth-error" role="alert">
            {failure}
          </p>
        )}
        <div className="reschedule-actions">
          <button type="submit" aria-disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button type="button" className="header-link" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
