import { useId } from "react";
import { FoldedPart } from "./FoldedPart.js";
import { deadlineFromInput, deadlineText, type DeadlineInput } from "../lib/deadline.js";

interface DeadlineFieldsProps {
  value: DeadlineInput;
  onChange: (value: DeadlineInput) => void;
}

/** Sets, changes and removes a deadline: a date, and a time if there is
 * one. */
export function DeadlineFields({ value, onChange }: DeadlineFieldsProps) {
  const hintId = useId();
  const deadline = deadlineFromInput(value);
  return (
    <FoldedPart label="Deadline" summary={deadline ? deadlineText(deadline) : null}>
      <div className="deadline-fields">
        <label>
          Due date
          <input
            type="date"
            // Of a longer year, nothing could be stored.
            max="9999-12-31"
            value={value.date}
            aria-describedby={deadline ? hintId : undefined}
            onChange={(e) => onChange({ ...value, date: e.target.value })}
          />
        </label>
        {value.date && (
          <label>
            <span>
              Due time <span className="field-hint">(optional)</span>
            </span>
            <input type="time" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} />
          </label>
        )}
        {deadline && (
          <p id={hintId} className="field-hint">
            Due {deadlineText(deadline)}
            {value.time ? "." : ", at the end of the day."}
          </p>
        )}
      </div>
    </FoldedPart>
  );
}
