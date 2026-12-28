import { useEffect, useId, useRef, useState } from "react";
import type { Session } from "../lib/session.js";
import { discardWaiting, syncCheckoffs, waitingChanges } from "../lib/stateFileSync.js";
import { ModalDialog } from "./ModalDialog.js";

interface SignOutDialogProps {
  session: Session;
  onStay: () => void;
  onSignOut: () => void;
  returnFocus: () => void;
}

/** How long to wait for the changes to be saved before asking. */
const SAVE_WAIT_MS = 8_000;

/**
 * Shown when signing out while check-offs are waiting to be saved. It tries
 * to save them first, and only asks if that doesn't work.
 */
export function SignOutDialog({ session, onStay, onSignOut, returnFocus }: SignOutDialogProps) {
  const [waiting, setWaiting] = useState(() => waitingChanges(session).length);
  const [saving, setSaving] = useState(true);
  const stayRef = useRef<HTMLButtonElement>(null);
  const messageId = useId();
  const signOutRef = useRef(onSignOut);
  useEffect(() => {
    signOutRef.current = onSignOut;
  });

  useEffect(() => {
    let open = true;
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, SAVE_WAIT_MS)));
    void Promise.race([syncCheckoffs(session).catch(() => {}), late]).then(() => {
      clearTimeout(timer);
      // Staying signed in closes this. It must not sign out after that.
      if (!open) return;
      const left = waitingChanges(session).length;
      if (left === 0) signOutRef.current();
      setWaiting(left);
      setSaving(false);
    });
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [session]);

  const changes = waiting === 1 ? "1 change" : `${waiting} changes`;
  const them = waiting === 1 ? "it" : "them";
  return (
    <ModalDialog
      label="Sign out"
      describedBy={messageId}
      // The one that loses nothing.
      initialFocus={stayRef}
      onClose={onStay}
      returnFocus={returnFocus}
    >
      <div className="delete-choice">
        {/* The same element throughout, so that the outcome is announced. */}
        <p id={messageId} role="status">
          {saving
            ? `Saving ${changes} to your check-offs before signing out…`
            : `${changes} to your check-offs couldn’t be saved yet. If you keep ${them}, ${them === "it" ? "it stays" : "they stay"} encrypted on this device, and will be saved when you sign in here again.`}
        </p>
        <div className="delete-choice-actions">
          <button ref={stayRef} type="button" onClick={onStay}>
            Stay signed in
          </button>
          {!saving && (
            <>
              <button type="button" onClick={onSignOut}>
                Sign out and keep {them}
              </button>
              <button
                type="button"
                onClick={() => {
                  discardWaiting(session.userId);
                  onSignOut();
                }}
              >
                Sign out and discard {them}
              </button>
            </>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
