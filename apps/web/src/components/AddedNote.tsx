import { useEffect, useId, useRef } from "react";

interface AddedNoteProps {
  /** What just happened to an event, or null when there is nothing to say. */
  text: string | null;
  /** Whether to scroll to it. Only for someone who is using the form: it
   * would take anyone else away from what has the focus. */
  intoView?: boolean;
  onShow: () => void;
}

export function when(at: Date): string {
  return at.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Says where an event went that isn't in view, and offers to go there. */
export function AddedNote({ text, intoView = true, onShow }: AddedNoteProps) {
  const textId = useId();
  const noteRef = useRef<HTMLDivElement>(null);

  // On a phone the note can be below the screen when the event was added
  // from the title field. Scrolls no further than needed, and not at all
  // when it can be seen. (Absent in jsdom.)
  useEffect(() => {
    if (text && intoView) noteRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [text, intoView]);

  return (
    <div className="added-note" ref={noteRef}>
      {/* Always there: screen readers only announce changes to a live
          region they already know. */}
      <p role="status" id={textId}>
        {text}
      </p>
      {text && (
        <button type="button" className="header-link" aria-describedby={textId} onClick={onShow}>
          Show
        </button>
      )}
    </div>
  );
}
