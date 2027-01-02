import type { CheckState } from "../lib/stateFile.js";

export interface JustChecked {
  eventId: string;
  /** The names of its occurrences, [""] for what doesn't repeat. */
  occurrences: string[];
  title: string;
  /** The key its row has when it isn't done. */
  row: string;
  state: CheckState;
  /** What it was before, which undoing brings back. */
  was: CheckState;
  /** What it was before it was undone. */
  undid?: CheckState;
  /** Not after undoing it. */
  canUndo: boolean;
}

interface DoneNoteProps {
  checked: JustChecked | null;
  /** Why something couldn't be checked off, or isn't saved. */
  problem: string | null;
  /** The title of what comes next. */
  next?: string | null;
  /** What else just became of something. */
  said?: string | null;
  onUndo: (checked: JustChecked) => void;
}

const SAID: Record<CheckState, string> = {
  done: "is done.",
  dismissed: "is dismissed. It isn’t marked done.",
  none: "isn’t done any more.",
};

/** Says what was just checked off, and offers to undo it. It stays until
 * something else is: nobody has to be quick. */
export function DoneNote({ checked, problem, next, said, onUndo }: DoneNoteProps) {
  const name = checked && (checked.title.trim() || "Untitled event");
  return (
    <div className="added-note done-note">
      {/* Always there, so that it is announced. */}
      <p role="status">
        {problem ?? (checked ? `“${name}” ${checked.undid === "dismissed" ? "is back on the list." : SAID[checked.state]}` : said)}
        {!problem && checked?.state === "done" && next != null && ` Next: ${next.trim() || "Untitled event"}.`}
      </p>
      {checked?.canUndo && !problem && (
        <button type="button" className="header-link" aria-label={`Undo: ${name}`} onClick={() => onUndo(checked)}>
          Undo
        </button>
      )}
    </div>
  );
}
