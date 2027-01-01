import type { Checkable } from "../lib/checkoffs.js";

export interface JustChecked extends Checkable {
  title: string;
  /** The key its row has when it isn't done. */
  row: string;
  done: boolean;
  /** Not after undoing it. */
  canUndo: boolean;
}

interface DoneNoteProps {
  checked: JustChecked | null;
  /** Why something couldn't be checked off, or isn't saved. */
  problem: string | null;
  /** The title of what comes next. */
  next?: string | null;
  onUndo: (checked: JustChecked) => void;
}

/** Says what was just checked off, and offers to undo it. It stays until
 * something else is: nobody has to be quick. */
export function DoneNote({ checked, problem, next, onUndo }: DoneNoteProps) {
  const name = checked && (checked.title.trim() || "Untitled event");
  return (
    <div className="added-note done-note">
      {/* Always there, so that it is announced. */}
      <p role="status">
        {problem ?? (checked && `“${name}” ${checked.done ? "is done." : "isn’t done any more."}`)}
        {!problem && checked?.done && next != null && ` Next: ${next.trim() || "Untitled event"}.`}
      </p>
      {checked?.canUndo && !problem && (
        <button type="button" className="header-link" aria-label={`Undo: ${name}`} onClick={() => onUndo(checked)}>
          Undo
        </button>
      )}
    </div>
  );
}
