import { useEffect } from "react";
import type { Session } from "../lib/session.js";
import { syncCheckoffs, waitingChanges } from "../lib/stateFileSync.js";

/** Saves check-offs that were left waiting on this device: when the person
 * signs in or opens the app, and when the network is back. */
export function useWaitingCheckoffs(session: Session): void {
  useEffect(() => {
    const save = () => {
      // Whatever goes wrong, they keep waiting, and signing out says so.
      if (waitingChanges(session).length > 0) void syncCheckoffs(session).catch(() => {});
    };
    save();
    window.addEventListener("online", save);
    return () => window.removeEventListener("online", save);
  }, [session]);
}
