import { useId } from "react";
import { FoldedPart } from "./FoldedPart.js";
import { deadlineAfter, dueAfterFromInput, dueAfterText, dueExample, dueUnits, type DueAfterInput } from "../lib/deadline.js";

interface DueAfterFieldsProps {
  value: DueAfterInput;
  onChange: (value: DueAfterInput) => void;
  /** When the first one starts, for the example. */
  start: Date;
  timeZone?: string;
}

/** The deadline of something that repeats: how long after each start. */
export function DueAfterFields({ value, onChange, start, timeZone }: DueAfterFieldsProps) {
  const hintId = useId();
  const read = dueAfterFromInput(value);
  const after = typeof read === "string" ? undefined : read;
  return (
    <FoldedPart label="Deadline" summary={after ? dueAfterText(after) : null}>
      <div className="deadline-fields">
        <label>
          {dueUnits[value.unit].label}
          <input
            type="number"
            inputMode="numeric"
            // No limits here: a browser stops the whole form for those,
            // without saying why while this part is folded.
            step="any"
            value={value.count}
            aria-describedby={hintId}
            onChange={(e) => onChange({ ...value, count: e.target.value })}
          />
        </label>
        {value.unit === "days" && value.count && (
          <label>
            <span>
              Due time <span className="field-hint">(optional)</span>
            </span>
            <input type="time" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} />
          </label>
        )}
        <p id={hintId} className="field-hint">
          {typeof read === "string"
            ? read
            : after
              ? `${dueExample(start, deadlineAfter(after, start, timeZone))}${"days" in after && !after.time ? ", at the end of the day" : ""}.`
              : value.unit === "days"
                ? "0 is the day it starts."
                : "Counted from each start."}
        </p>
      </div>
    </FoldedPart>
  );
}
