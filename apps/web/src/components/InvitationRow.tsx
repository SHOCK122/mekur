import type { Invitation } from "../lib/social.js";
import { when } from "./AddedNote.js";
import { itemName } from "./NestingFields.js";

interface InvitationRowProps {
  invitation: Invitation;
  /** Who it is from, as this person should see it. */
  sender: string;
  /** Whether to offer to connect with or block the sender. */
  canConnect: boolean;
  busy: boolean;
  onAccept: () => void;
  onReject: () => void;
  onConnect: (state: "connected" | "blocked") => void;
}

const under = (count = 0) => (count === 0 ? "" : count === 1 ? " and 1 item under it" : ` and ${count} items under it`);

export function InvitationRow({ invitation, sender, canConnect, busy, onAccept, onReject, onConnect }: InvitationRowProps) {
  const { payload } = invitation;
  /** What it says it is for. Older invitations don't. */
  const event = payload?.title === undefined ? null : itemName({ title: payload.title });
  /** The buttons look alike in every row, so their names say which it is. */
  const named = (action: string) => (event === null ? undefined : `${action} ${event}`);

  return (
    <li className="invitation">
      <span className="invitation-text">
        {!payload ? (
          <>
            {sender} invited you to something this version of the app can&rsquo;t show. Reload the page to update the
            app, then accept it.
          </>
        ) : event === null ? (
          <>
            {sender} invited you to an event{under(payload.nested?.length)}
          </>
        ) : (
          // The title is the sender's text. Quoted and in <bdi>, it can't
          // change how the rest reads.
          <>
            {sender} invited you to &ldquo;<bdi>{event}</bdi>&rdquo;
            {payload.startTime && `, ${when(new Date(payload.startTime))}`}
            {payload.startTime && payload.nested ? "," : ""}
            {under(payload.nested?.length)}
          </>
        )}
      </span>
      {/* aria-disabled: a natively disabled button loses focus. */}
      <div className="invitation-actions">
        {payload && (
          <button type="button" onClick={onAccept} aria-label={named("Accept")} aria-disabled={busy}>
            Accept
          </button>
        )}
        <button type="button" onClick={onReject} aria-label={named("Reject")} aria-disabled={busy}>
          Reject
        </button>
        {canConnect && (
          <>
            <button
              type="button"
              onClick={() => onConnect("connected")}
              aria-label={named(`Add connection with ${sender}, who sent`)}
              aria-disabled={busy}
            >
              Add connection
            </button>
            <button
              type="button"
              className="invitation-block"
              onClick={() => onConnect("blocked")}
              aria-label={named(`Block ${sender}, who sent`)}
              aria-disabled={busy}
            >
              Block
            </button>
          </>
        )}
      </div>
    </li>
  );
}
