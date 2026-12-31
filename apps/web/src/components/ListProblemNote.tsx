import type { ListProblem } from "../hooks/useLists.js";
import { typedIn, type EntryChange } from "../lib/lists.js";

interface ListProblemNoteProps {
  problem: ListProblem;
  /** Still to be saved. */
  pending: readonly EntryChange[];
  /** Whether the list isn't among the person's lists now. */
  missing?: boolean;
  onRetry: () => void;
  onDiscard: () => void;
}

/** Says what wasn't saved. What was typed is named once it can't be seen in
 * the list, so that it isn't lost. */
export function ListProblemNote({ problem, pending, missing = false, onRetry, onDiscard }: ListProblemNoteProps) {
  const { text, waiting, lost } = problem;
  const typed = missing ? [...lost, ...typedIn(pending)] : lost;
  return (
    <div className="list-problem">
      <div role="alert">
        <p className="auth-error">
          {missing && `“${problem.name}”: `}
          {text}
        </p>
        {typed.length > 0 && (
          <>
            <p>Not saved:</p>
            <ul>
              {typed.map((entry, i) => (
                <li key={i}>{entry}</li>
              ))}
            </ul>
          </>
        )}
      </div>
      {waiting && (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
      {(missing || lost.length > 0) && (
        <button type="button" className="header-link" onClick={onDiscard}>
          {waiting ? "Discard" : "Close this message"}
        </button>
      )}
    </div>
  );
}
