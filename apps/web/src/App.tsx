import { useEffect, useRef, useState } from "react";
import { AuthForm } from "./components/AuthForm.js";
import { AppHeader } from "./components/AppHeader.js";
import { Schedule } from "./components/Schedule.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { SignOutDialog } from "./components/SignOutDialog.js";
import { useEvents } from "./hooks/useEvents.js";
import { useWaitingCheckoffs } from "./hooks/useWaitingCheckoffs.js";
import { clearEventCaches } from "./lib/eventCache.js";
import { clearKeyringCache } from "./lib/keyring.js";
import { releaseSubscription } from "./lib/push.js";
import { loadSession, saveSession, clearSession, type Session } from "./lib/session.js";
import { forgetOlderFiles, waitingChanges } from "./lib/stateFileSync.js";

interface SignedInProps {
  session: Session;
  onLogout: () => void;
  onSignInAgain: () => void;
}

function SignedIn({ session, onLogout, onSignInAgain }: SignedInProps) {
  const data = useEvents(session);
  useWaitingCheckoffs(session);
  return (
    <div className="app-authenticated">
      <ErrorBoundary what="The top of the page" onSignOut={onLogout}>
        <AppHeader session={session} onLogout={onLogout} onEventsChanged={() => void data.refresh()} />
      </ErrorBoundary>
      <div className={data.sessionEnded ? "session-ended" : undefined}>
        {/* Always present, so that the message is announced when it comes. */}
        <span role="status">{data.sessionEnded && "Your session has ended."}</span>
        {data.sessionEnded && (
          <button type="button" onClick={onSignInAgain}>
            Sign in again
          </button>
        )}
      </div>
      <ErrorBoundary what="Your schedule" onSignOut={onLogout}>
        <Schedule session={session} data={data} />
      </ErrorBoundary>
    </div>
  );
}

/** Check-offs that haven't been saved stay, encrypted with a key that is
 * gone after this. */
function signOut() {
  // In the background, with the session as it was.
  releaseSubscription(loadSession());
  clearSession();
  clearKeyringCache();
  clearEventCaches();
  forgetOlderFiles();
}

export function App() {
  return (
    <ErrorBoundary what="The app" onSignOut={signOut}>
      <AppContent />
    </ErrorBoundary>
  );
}

function AppContent() {
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [returningUsername, setReturningUsername] = useState<string>();

  function handleAuthenticated(newSession: Session) {
    saveSession(newSession);
    setSession(newSession);
  }

  // Nobody is signed in: also when the session was lost some other way, or
  // signing out was interrupted.
  useEffect(() => {
    if (session) return;
    releaseSubscription(null);
    clearEventCaches();
  }, [session]);

  // Set while asking what to do with check-offs that aren't saved yet.
  const [signingOut, setSigningOut] = useState(false);
  const focusedRef = useRef<Element | null>(null);

  function handleLogout() {
    if (session && waitingChanges(session).length > 0) {
      focusedRef.current = document.activeElement;
      setSigningOut(true);
    } else endSession();
  }

  function endSession() {
    setSigningOut(false);
    signOut();
    setReturningUsername(undefined);
    setSession(null);
  }

  function handleSignInAgain(ended: Session) {
    // Another tab may have signed in again already. Use that session rather
    // than ending it.
    const stored = loadSession();
    if (stored && stored.token !== ended.token) {
      setSession(stored);
      return;
    }
    signOut();
    setReturningUsername(ended.username);
    setSession(null);
  }

  return (
    <main className="app-shell">
      {session ? (
        <SignedIn
          key={session.token}
          session={session}
          onLogout={handleLogout}
          onSignInAgain={() => handleSignInAgain(session)}
        />
      ) : (
        <AuthForm onAuthenticated={handleAuthenticated} returningUsername={returningUsername} />
      )}
      {session && signingOut && (
        <SignOutDialog
          session={session}
          onStay={() => setSigningOut(false)}
          onSignOut={endSession}
          returnFocus={() => {
            if (focusedRef.current instanceof HTMLElement) focusedRef.current.focus();
          }}
        />
      )}
    </main>
  );
}
