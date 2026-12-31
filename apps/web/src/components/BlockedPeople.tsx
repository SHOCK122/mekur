import { useRef, useState } from "react";
import type { Connection } from "../lib/social.js";

interface BlockedPeopleProps {
  people: Connection[];
  busy: boolean;
  /** Resolves to whether it worked. */
  onUnblock: (person: Connection) => Promise<boolean>;
}

/** Everyone who is blocked, to change one's mind later. */
export function BlockedPeople({ people, busy, onUnblock }: BlockedPeopleProps) {
  const statusRef = useRef<HTMLParagraphElement>(null);
  const [said, setSaid] = useState("");

  async function unblock(person: Connection) {
    if (busy) return;
    setSaid("");
    if (!(await onUnblock(person))) return;
    setSaid(`${person.displayName} is no longer blocked.`);
    // The button that was pressed goes. From here, Tab goes on to the rest.
    statusRef.current?.focus();
  }

  return (
    <section className="blocked-people" aria-label="Blocked people">
      <p>
        {people.length === 0 ? "Nobody is blocked." : "You don’t see invitations from these people."} Blocks are kept on
        this device only.
      </p>
      <p ref={statusRef} role="status" tabIndex={-1}>
        {said}
      </p>
      {people.length > 0 && (
        <ul>
          {people.map((person) => (
            <li key={person.publicKey}>
              <bdi>{person.displayName}</bdi>
              <button
                type="button"
                onClick={() => unblock(person)}
                aria-label={`Unblock ${person.displayName}`}
                aria-disabled={busy}
              >
                Unblock
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
