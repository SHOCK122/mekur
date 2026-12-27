import { useEffect, useState } from "react";
import { AuthForm } from "./components/AuthForm.js";
import { AppHeader } from "./components/AppHeader.js";
import { Schedule } from "./components/Schedule.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { useEvents } from "./hooks/useEvents.js";
import { clearEventCaches } from "./lib/eventCache.js";
import { clearKeyringCache } from "./lib/keyring.js";
import { releaseSubscription } from "./lib/push.js";
import { loadSession, saveSession, clearSession, type Session } from "./lib/session.js";

function SignedIn({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const data = useEvents(session);
  return (
    <div className="app-authenticated">
      <ErrorBoundary what="The top of the page" onSignOut={onLogout}>
        <AppHeader session={session} onLogout={onLogout} onEventsChanged={() => void data.refresh()} />
      </ErrorBoundary>
      <ErrorBoundary what="Your schedule" onSignOut={onLogout}>
        <Schedule session={session} data={data} />
      </ErrorBoundary>
    </div>
  );
}

function signOut() {
  // In the background, with the session as it was.
  releaseSubscription(loadSession());
  clearSession();
  clearKeyringCache();
  clearEventCaches();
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

  function handleLogout() {
    signOut();
    setSession(null);
  }

  return (
    <main className="app-shell">
      {session ? (
        <SignedIn key={session.userId} session={session} onLogout={handleLogout} />
      ) : (
        <AuthForm onAuthenticated={handleAuthenticated} />
      )}
    </main>
  );
}
