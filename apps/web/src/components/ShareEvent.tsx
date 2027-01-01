import { useId, useMemo, useRef, useState } from "react";
import { MAX_NESTED_IN_INVITE, MAX_SHARED_TAGS } from "@schedule-app/shared";
import { resolveTag, sendInvite, loadConnections } from "../lib/social.js";
import { createShareCode, type DecryptedEvent } from "../lib/events.js";
import { hasStart } from "../lib/eventContent.js";
import type { TagDefinition } from "../lib/itemDetails.js";
import { findEntry } from "../lib/keyring.js";
import { underShared } from "../lib/nesting.js";
import { nextStart } from "../lib/recurrence.js";
import { shareCheckoffs } from "../lib/stateFileSync.js";
import { unsharedNames } from "../lib/tags.js";
import { itemName } from "./NestingFields.js";
import type { Session } from "../lib/session.js";

interface ShareEventProps {
  session: Session;
  event: DecryptedEvent;
  /** All of them, for what is under this one. */
  events?: DecryptedEvent[];
  /** The person's own tags. */
  tags?: TagDefinition[];
  /** These save at once, and resolve to whether it was saved. If not,
   * `saveError` says why. */
  onShareTags?: (names: string[]) => Promise<boolean>;
  onMakeTagsPrivate?: () => Promise<boolean>;
  saveError?: string | null;
  /** The item itself changed, so that what is checked off can be shared. */
  onShared?: () => void;
  onClose: () => void;
}

const NO_EVENTS: DecryptedEvent[] = [];
const NO_TAGS: TagDefinition[] = [];
const no = () => Promise.resolve(false);

export function ShareEvent({
  session,
  event,
  events = NO_EVENTS,
  tags = NO_TAGS,
  onShareTags = no,
  onMakeTagsPrivate = no,
  saveError = null,
  onShared,
  onClose,
}: ShareEventProps) {
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [shareCode, setShareCode] = useState<string | null>(null);
  // Saved connections become suggestions; they're the people you've chosen
  // to keep, so they're the likeliest to invite.
  const [suggestions] = useState(() =>
    loadConnections(session.userId).filter((c) => c.state === "connected" && c.username)
  );

  const under = useMemo(() => underShared(events, event.id), [events, event.id]);
  const tooMany = under.items.length > MAX_NESTED_IN_INVITE;
  const [withUnder, setWithUnder] = useState(false);
  const underId = useId();

  const shared = event.tags ?? [];
  const unshared = unsharedNames(event, tags);
  const tagsHeadingId = useId();
  const tagsRef = useRef<HTMLElement>(null);
  const [tagsSaid, setTagsSaid] = useState("");

  async function changeTags(change: () => Promise<boolean>, text: string) {
    if (busy) return;
    setBusy(true);
    setTagsSaid("");
    const saved = await change();
    setBusy(false);
    if (!saved) return;
    // The button that was pressed goes.
    tagsRef.current?.focus();
    setTagsSaid(text);
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !tag.trim()) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const entry = await findEntry(session, event.id);
      if (!entry) throw new Error("You no longer have access to this event.");
      const along = withUnder && !tooMany ? under.items : [];
      const nested = await Promise.all(
        along.map(async ({ id, parent, title }) => {
          const held = await findEntry(session, id);
          if (!held) throw new Error(`You no longer have access to “${itemName({ title })}”.`);
          const { eventId, viewToken, eventKey } = held;
          return { eventId, viewToken, eventKey, parent };
        })
      );
      const start = hasStart(event) ? nextStart(event, new Date()) : null;
      // After the checks: this uses up a one-time code.
      const target = await resolveTag(session, tag);
      await shareCheckoffs(session, [event.id, ...along.map(({ id }) => id)], target.viaCode ? null : target.publicKey);
      // View access only: an invitee who should edit can be given an edit
      // capability later, but over-granting can't be taken back.
      await sendInvite(
        session,
        target,
        { eventId: event.id, viewToken: entry.viewToken, eventKey: entry.eventKey },
        nested,
        { title: event.title, startTime: start?.toISOString() }
      );
      setStatus(
        target.viaCode
          ? "Invitation sent. Neither of you learns who the other is."
          : `Invitation sent to ${target.displayName}.`
      );
      setTag("");
      onShared?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the invitation");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCode() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await shareCheckoffs(session, [event.id], null);
      setShareCode(await createShareCode(session, event.id));
      onShared?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create a code");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="share-panel">
      <h3>Share &ldquo;{event.title}&rdquo;</h3>

      <form onSubmit={handleInvite} className="share-form">
        <label className="inline-label">
          Username or one-time code
          <input
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            placeholder="e.g. ada or ABCD2345"
            list={suggestions.length > 0 ? "share-suggestions" : undefined}
          />
        </label>
        {suggestions.length > 0 && (
          <datalist id="share-suggestions">
            {suggestions.map((c) => (
              <option key={c.publicKey} value={c.username}>
                {c.displayName}
              </option>
            ))}
          </datalist>
        )}
        <p className="field-hint">
          Everyone who has this item can also see what was checked off in it, now and before they joined.
        </p>
        {under.items.length > 0 && (
          <div className="share-under">
            {tooMany ? (
              <p>
                {under.items.length} items are under this. At most {MAX_NESTED_IN_INVITE} can be sent along, so only this
                item is sent.
              </p>
            ) : (
              <label>
                <input
                  type="checkbox"
                  checked={withUnder}
                  aria-describedby={underId}
                  onChange={(e) => setWithUnder(e.target.checked)}
                />
                <span>
                  Also send what is under it ({under.items.length} {under.items.length === 1 ? "item" : "items"})
                </span>
              </label>
            )}
            {!tooMany && (
              <div id={underId}>
                <ul>
                  {under.items.map(({ id, title, level }) => (
                    <li key={id} style={{ marginInlineStart: `${level - 1}rem` }}>
                      {itemName({ title })}
                    </li>
                  ))}
                </ul>
                <p className="field-hint">
                  They can view these, not change them. What you put under it later isn&rsquo;t sent.
                </p>
              </div>
            )}
            {under.left.length > 0 && !tooMany && (
              <p className="field-hint">
                Not sent, because you can only view {under.left.length === 1 ? "it" : "them"}:{" "}
                {under.left.map((title) => itemName({ title })).join(", ")}.
              </p>
            )}
          </div>
        )}
        {/* aria-disabled: a natively disabled button loses focus. */}
        <button type="submit" aria-disabled={busy || !tag.trim()}>
          {busy ? "Working…" : "Send invitation"}
        </button>
      </form>

      {(shared.length > 0 || unshared.length > 0) && (
        <section ref={tagsRef} tabIndex={-1} className="share-tags" aria-labelledby={tagsHeadingId}>
          <h4 id={tagsHeadingId}>Tags</h4>
          {shared.length > 0 && (
            <>
              <p>
                Shared: <strong>{shared.join(", ")}</strong>. Everyone who has this item sees them.
                Making {shared.length === 1 ? "it" : "them"} private doesn&rsquo;t undo that others have seen {shared.length === 1 ? "it" : "them"}.
              </p>
              <button
                type="button"
                aria-disabled={busy}
                onClick={() => changeTags(onMakeTagsPrivate, "The tags are private again.")}
              >
                Make {shared.length === 1 ? "it" : "them"} private
              </button>
            </>
          )}
          {unshared.length > 0 && (
            <>
              <p>
                Only you see: <strong>{unshared.join(", ")}</strong>. If you share{" "}
                {unshared.length === 1 ? "it" : "them"}, everyone who has this item will see{" "}
                {unshared.length === 1 ? "it" : "them"}, now and later.
              </p>
              {shared.length + unshared.length > MAX_SHARED_TAGS ? (
                <p>An item can have at most {MAX_SHARED_TAGS} shared tags.</p>
              ) : (
                <button
                  type="button"
                  aria-disabled={busy}
                  onClick={() => changeTags(() => onShareTags(unshared), "The tags are shared.")}
                >
                  Share {unshared.length === 1 ? "this tag" : "these tags"}
                </button>
              )}
            </>
          )}
          <p role="status">{tagsSaid}</p>
          {saveError && (
            <p className="auth-error" role="alert">
              {saveError}
            </p>
          )}
        </section>
      )}

      <div className="share-code-section">
        <button type="button" onClick={handleCreateCode} aria-disabled={busy}>
          Create a shareable event code
        </button>
        {under.items.length > 0 && <p className="field-hint">A code is for this item alone.</p>}
        {shareCode && (
          <div className="share-code-result">
            <p className="share-code-value" aria-live="polite">
              {shareCode}
            </p>
            <p className="share-code-warning">
              Treat this like a password. It contains the key to this event, so
              anyone you send it to &mdash; or anyone they forward it to &mdash;
              can read the event. It can&rsquo;t be turned off yet.
            </p>
          </div>
        )}
      </div>

      {status && (
        <p className="share-status" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}

      <button type="button" className="header-link" onClick={onClose}>
        Done
      </button>
    </div>
  );
}
