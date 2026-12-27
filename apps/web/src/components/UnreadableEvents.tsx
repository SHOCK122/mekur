import { useId, useRef, useState } from "react";
import type { UnreadableEvent } from "../lib/events.js";
import { ModalDialog } from "./ModalDialog.js";

interface UnreadableEventsProps {
  events: UnreadableEvent[];
  /** Removes it from this account's schedule only. */
  onRemove: (eventId: string) => void;
  /** Puts focus somewhere that is still there after a removal. */
  focusAfterRemove: () => void;
}

const MAX_TITLE_LENGTH = 100;
const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function nameOf(event: UnreadableEvent): string {
  if (event.title) {
    return event.title.length > MAX_TITLE_LENGTH ? `${event.title.slice(0, MAX_TITLE_LENGTH)}…` : event.title;
  }
  return event.updatedAt ? `Event last changed ${formatDate.format(new Date(event.updatedAt))}` : "Unknown event";
}

/** Events this account holds but can't show, so they aren't silently
 * missing and can be removed. */
export function UnreadableEvents({ events, onRemove, focusAfterRemove }: UnreadableEventsProps) {
  const [removing, setRemoving] = useState<UnreadableEvent | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const questionId = useId();

  if (events.length === 0) return null;

  return (
    <section className="unreadable-events" aria-labelledby={headingId}>
      <h2 id={headingId}>
        {events.length === 1 ? "1 event can’t be displayed" : `${events.length} events can’t be displayed`}
      </h2>
      <p className="field-hint">They may be damaged, or made with a newer version of the app.</p>
      <ul>
        {events.map((event) => (
          <li key={event.id}>
            <span>{nameOf(event)}</span>
            <button
              type="button"
              className="header-link"
              aria-label={`Remove ${nameOf(event)} from my schedule`}
              onClick={(e) => {
                openerRef.current = e.currentTarget;
                setRemoving(event);
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>

      {removing && (
        <ModalDialog
          label="Remove event"
          describedBy={questionId}
          initialFocus={cancelRef}
          onClose={() => setRemoving(null)}
          returnFocus={() => (openerRef.current?.isConnected ? openerRef.current.focus() : focusAfterRemove())}
        >
          <div className="delete-choice">
            <p id={questionId}>
              Remove &ldquo;{nameOf(removing)}&rdquo; from your schedule? You can&rsquo;t undo this. To get it back,
              someone who has it would have to share it with you again.
            </p>
            <div className="delete-choice-actions">
              <button
                type="button"
                onClick={() => {
                  // This entry is about to go, so focus can't return to it.
                  openerRef.current = null;
                  setRemoving(null);
                  onRemove(removing.id);
                }}
              >
                Remove
              </button>
              <button ref={cancelRef} type="button" className="header-link" onClick={() => setRemoving(null)}>
                Cancel
              </button>
            </div>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
