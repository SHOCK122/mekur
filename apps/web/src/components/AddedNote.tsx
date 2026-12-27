import { useEffect, useId, useRef } from "react";

interface AddedNoteProps {
  /** When the event that was just added first happens, or null when there
   * is nothing to say. */
  at: Date | null;
  onShow: () => void;
}

function when(at: Date): string {
  return at.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Confirms an event that was added outside the visible part of the
 * timeline, and offers to go there. */
export function AddedNote({ at, onShow }: AddedNoteProps) {
  const textId = useId();
  const noteRef = useRef<HTMLDivElement>(null);

  // On a phone the note can be below the screen when the event was added
  // from the title field. Scrolls no further than needed, and not at all
  // when it can be seen. (Absent in jsdom.)
  useEffect(() => {
    if (at) noteRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [at]);

  return (
    <div className="added-note" ref={noteRef}>
      {/* Always there: screen readers only announce changes to a live
          region they already know. */}
      <p role="status" id={textId}>
        {at && `Added for ${when(at)}`}
      </p>
      {at && (
        <button type="button" className="header-link" aria-describedby={textId} onClick={onShow}>
          Show
        </button>
      )}
    </div>
  );
}
