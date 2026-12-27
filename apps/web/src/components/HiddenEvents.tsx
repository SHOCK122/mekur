import { useId } from "react";
import type { DecryptedEvent } from "../lib/events.js";

interface HiddenEventsProps {
  events: DecryptedEvent[];
  onOpen: (eventId: string) => void;
}

/** Repeating events that have no occurrence left, so they are nowhere on
 * the timeline. Listed so they can still be opened, corrected or deleted. */
export function HiddenEvents({ events, onOpen }: HiddenEventsProps) {
  const headingId = useId();
  if (events.length === 0) return null;
  const one = events.length === 1;
  return (
    <section className="unreadable-events" aria-labelledby={headingId}>
      <h2 id={headingId}>{one ? "1 event isn’t on the timeline" : `${events.length} events aren’t on the timeline`}</h2>
      <p className="field-hint">
        {one ? "It repeats, but has" : "They repeat, but have"} no occurrences left. Open {one ? "it" : "one"} to change
        when it repeats, or to delete it.
      </p>
      <ul>
        {events.map((event) => {
          const name = event.title || "untitled event";
          return (
            <li key={event.id}>
              <span>{name}</span>
              <button type="button" className="header-link" aria-label={`Open ${name}`} onClick={() => onOpen(event.id)}>
                Open
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
