import { useEffect, useState } from "react";
import {
  register,
  login,
  getRegistrationMode,
  type RegistrationMode,
} from "../lib/api.js";
import type { Session } from "../lib/session.js";

interface AuthFormProps {
  onAuthenticated: (session: Session) => void;
  /** Who is signing in again, so only the password is left to type. */
  returningUsername?: string;
}

export function AuthForm({ onAuthenticated, returningUsername }: AuthFormProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState(returningUsername ?? "");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inviteCode, setInviteCode] = useState("");
  // Unknown until fetched. If the fetch fails the form stays as it always
  // was; the server still enforces its mode and its error is shown.
  const [registrationMode, setRegistrationMode] =
    useState<RegistrationMode | null>(null);

  useEffect(() => {
    if (mode !== "register" || registrationMode !== null) return;
    let cancelled = false;
    getRegistrationMode()
      .then((m) => {
        if (!cancelled) setRegistrationMode(m);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mode, registrationMode]);

  const needsInvite = mode === "register" && registrationMode === "invite";
  const signUpsClosed = mode === "register" && registrationMode === "closed";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const session =
        mode === "register"
          ? await register(
              username,
              displayName,
              password,
              needsInvite ? inviteCode : undefined,
            )
          : await login(username, password);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-card">
      <h1>Schedule</h1>
      {/* A live region that is always present, so the "closed" message,
          which arrives after the mode is fetched, is announced. */}
      <p className="auth-subtitle" aria-live="polite">
        {mode === "login"
          ? "Sign in to your calendar."
          : signUpsClosed
            ? "Sign-ups are closed on this server."
            : "Create an account."}
      </p>
      {signUpsClosed ? null : (
        <form onSubmit={handleSubmit} className="auth-form">
          <label>
            Username
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              pattern="[a-z0-9_.\-]{3,64}"
              title="Lowercase letters, numbers, and _ . - only (3-64 characters)"
              required
            />
            {mode === "register" && (
              <span className="field-hint">
                Lowercase letters, numbers, and _ . - only
              </span>
            )}
          </label>
          {mode === "register" && (
            <label>
              Display name
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
            </label>
          )}
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              autoFocus={returningUsername !== undefined}
              required
              minLength={8}
            />
          </label>
          {needsInvite && (
            <label>
              Invite code
              <input
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-describedby="invite-code-hint"
                required
              />
              <span id="invite-code-hint" className="field-hint">
                From whoever runs this server
              </span>
            </label>
          )}
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy}>
            {busy
              ? "Working\u2026"
              : mode === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>
      )}
      <button
        type="button"
        className="auth-switch"
        onClick={() => {
          setMode(mode === "login" ? "register" : "login");
          setError(null);
        }}
      >
        {mode === "login"
          ? "Need an account? Register"
          : "Already have an account? Sign in"}
      </button>
    </div>
  );
}
