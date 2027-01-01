import { sealToRecipient, openSealed } from "@schedule-app/crypto";
import {
  Base64KeySchema,
  EventInviteSchema,
  inviteTitle,
  MAX_PERSON_NAME_LENGTH,
  type EventInvite,
  type NestedItem,
  type SealedEnvelope,
} from "@schedule-app/shared";
import { apiFetch } from "./http.js";
import type { Session } from "./session.js";
import { isForEvent } from "./itemKind.js";
import { acceptSharedEvents } from "./events.js";

export interface FriendCode {
  code: string;
  createdAt: string;
}

export async function getFriendCode(session: Session): Promise<FriendCode> {
  return (await apiFetch(session, "/friend-code")).friendCode;
}

export async function rotateFriendCode(session: Session): Promise<FriendCode> {
  return (await apiFetch(session, "/friend-code/rotate", { method: "POST" })).friendCode;
}

export interface ResolvedTarget {
  userId: string;
  publicKey: string;
  displayName: string;
  username?: string;
  /** True when reached through a one-time code: the recipient stays
   * anonymous to the sender, and the sender stays anonymous in return. */
  viaCode: boolean;
}

/** Resolves a username or one-time friend code to someone invitable.
 * Resolving a CODE consumes it, which is why this is a POST. */
export async function resolveTag(session: Session, tag: string): Promise<ResolvedTarget> {
  return (await apiFetch(session, "/tags/resolve", { method: "POST", body: { tag: tag.trim() } })).target;
}

/** What an invite carries, sealed to the recipient. The capability and the
 * event key travel together -- without both the recipient can't read
 * anything, and the server can read neither. */
export type InvitePayload = Omit<EventInvite, "nested"> & { nested?: NestedItem[] };

/**
 * Shares an event by sealing a capability to someone's public key and
 * dropping it in their inbox. The server relays an opaque blob, records no
 * sender, and -- because each envelope uses a fresh ephemeral key -- can't
 * link two invites from the same person either.
 *
 * Named invites prove who sent them, inside the encryption, so the
 * recipient can connect with or block a real identity. Invites to someone
 * reached by one-time code stay anonymous both ways: that is the code's
 * whole purpose.
 *
 * `nested` is what is under the event, if the sender chose to share that
 * too. It is in the same envelope, so the server sees only a larger one.
 *
 * `about` says what the event is, so that a named invite can be answered
 * without accepting it first.
 */
export async function sendInvite(
  session: Session,
  target: ResolvedTarget,
  capability: { eventId: string; viewToken: string; editToken?: string; eventKey: string },
  nested: NestedItem[] = [],
  about?: { title: string; startTime?: string }
): Promise<void> {
  // Named one by one: a keyring entry also holds the sender's own details.
  const { eventId, viewToken, editToken, eventKey } = capability;
  const invite: InvitePayload & { pad?: string } = {
    kind: "event-invite",
    eventId,
    viewToken,
    ...(editToken ? { editToken } : {}),
    eventKey,
    viaCode: target.viaCode,
    ...(target.viaCode ? {} : { fromDisplayName: session.username, fromUsername: session.username }),
    ...(target.viaCode || !about ? {} : padded(about)),
    ...(nested.length > 0
      ? {
          nested: nested.map((item) => ({
            eventId: item.eventId,
            viewToken: item.viewToken,
            eventKey: item.eventKey,
            parent: item.parent,
          })),
        }
      : {}),
  };
  const sender = target.viaCode
    ? undefined
    : { publicKey: session.identityPublicKey, secretKey: session.identitySecretKey };
  await apiFetch(session, "/inbox/deliver", {
    method: "POST",
    body: { recipientId: target.userId, envelope: sealToRecipient(invite, target.publicKey, sender) },
  });
}

/** More than the longest title and a start take, in bytes: at most 4 for each
 * character of the title. */
const ABOUT_BYTES = 500;

/** Always the same size, so that the envelope's size, which the server sees,
 * says nothing about the title or whether there is a start. */
function padded(about: { title: string; startTime?: string }): { title: string; startTime?: string; pad: string } {
  const said = {
    title: inviteTitle(about.title),
    ...(about.startTime ? { startTime: new Date(about.startTime).toISOString() } : {}),
  };
  // Sealing writes the invitation as text inside other text, so a quotation
  // mark takes more room each time.
  const bytes = new TextEncoder().encode(JSON.stringify(JSON.stringify(said))).length;
  return { ...said, pad: " ".repeat(Math.max(0, ABOUT_BYTES - bytes)) };
}

/** Who an invitation says it is from. */
type InviteSender = Pick<InvitePayload, "fromDisplayName" | "fromUsername" | "viaCode">;

export interface Invitation {
  messageId: string;
  /** Null when it is for a kind of item this version doesn't know. A newer
   * version can accept it, so it stays in the inbox. */
  payload: InvitePayload | null;
  from: InviteSender;
  receivedAt: string;
  /** The sender's *verified* public key, or null for an anonymous invite.
   * This, not any name, is what connections and blocks are keyed by. */
  senderPublicKey: string | null;
}

export interface Inbox {
  invitations: Invitation[];
  /** Messages to delete. They can never be used: corrupt, not a valid
   * invitation, a forged sender proof, or sealed to a stale key. Or they are
   * of a kind this version doesn't know, and there are too many of those, or
   * they are too old, or from someone who is blocked. Left in place they'd
   * count toward the server's inbox cap forever. */
  unreadable: string[];
  /** Whether there may be older messages than these. */
  full: boolean;
}

/** Most messages that the server returns at once, the newest first. */
const INBOX_PAGE = 200;
/** Messages of a kind this version doesn't know stay for a newer one, up to
 * this many and for this long. So they never hide invitations. */
export const MAX_UNKNOWN = 50;
export const UNKNOWN_MS = 30 * 24 * 3_600_000;

/** Whether it says what it is, and that isn't an invitation. */
function isUnknownKind(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const { kind } = payload as { kind?: unknown };
  return typeof kind === "string" && kind !== "event-invite";
}

/**
 * Reads the inbox. Every message is sealed to this account's public key, so
 * it opens with our own secret key alone -- no need to know, or guess, who
 * sent it. A message that fails to open is reported, not thrown, so one bad
 * message can't break the whole list.
 *
 * Messages from `undoable`, who was just blocked, aren't reported: undoing
 * that brings them back.
 */
export async function readInbox(session: Session, undoable: string | null = null): Promise<Inbox> {
  const body = await apiFetch(session, "/inbox");
  const invitations: Invitation[] = [];
  const unreadable: string[] = [];
  const unknown: { id: string; at: number }[] = [];
  for (const message of body.messages as { id: string; envelope: SealedEnvelope; createdAt: string }[]) {
    try {
      const opened = openSealed(message.envelope, session.identitySecretKey);
      if (isUnknownKind(opened.payload)) {
        const sender = Base64KeySchema.nullable().parse(opened.senderPublicKey);
        if (sender !== undoable && findConnection(session.userId, sender)?.state === "blocked") unreadable.push(message.id);
        else unknown.push({ id: message.id, at: new Date(message.createdAt).getTime() });
        continue;
      }
      const payload = isNewerInvite(opened.payload) ? null : readInvite(opened.payload);
      invitations.push({
        messageId: message.id,
        payload,
        from: payload ?? newerInviteSender(opened.payload as Record<string, unknown>),
        receivedAt: message.createdAt,
        // Connections and blocks compare keys as strings.
        senderPublicKey: Base64KeySchema.nullable().parse(opened.senderPublicKey),
      });
    } catch {
      unreadable.push(message.id);
    }
  }
  unknown.sort((a, b) => b.at - a.at);
  const cut = Date.now() - UNKNOWN_MS;
  unreadable.push(...unknown.filter(({ at }, i) => i >= MAX_UNKNOWN || at < cut).map(({ id }) => id));
  return { invitations, unreadable, full: body.messages.length >= INBOX_PAGE };
}

function readInvite(raw: unknown): InvitePayload {
  const { nested, ...invite } = EventInviteSchema.parse(raw);
  // Whoever has a one-time code isn't known, so nothing they wrote is shown.
  if (invite.viaCode) {
    delete invite.title;
    delete invite.startTime;
  }
  const items = new Map<string, NestedItem>();
  for (const item of nested ?? []) {
    if (item && item.eventId !== invite.eventId && !items.has(item.eventId)) items.set(item.eventId, item);
  }
  return items.size > 0 ? { ...invite, nested: [...items.values()] } : invite;
}

/** An invitation to a kind of item this version doesn't know. */
function isNewerInvite(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  return (payload as { kind?: unknown }).kind === "event-invite" && !isForEvent(payload);
}

/** Only what is in the expected form: the rest of the invitation isn't
 * checked, because a newer version may write it differently. */
function newerInviteSender(payload: Record<string, unknown>): InviteSender {
  const { fromDisplayName, fromUsername } = EventInviteSchema.shape;
  return {
    fromDisplayName: fromDisplayName.safeParse(payload.fromDisplayName).data,
    fromUsername: fromUsername.safeParse(payload.fromUsername).data,
    viaCode: payload.viaCode !== false,
  };
}

export async function acceptInvitation(session: Session, invitation: Invitation): Promise<void> {
  if (!invitation.payload) throw new Error("Reload the page to update the app, then accept this invitation.");
  const { eventId, viewToken, editToken, eventKey, nested = [] } = invitation.payload;
  await acceptSharedEvents(session, { eventId, viewToken, editToken, eventKey }, nested);
  await dismissInvitation(session, invitation.messageId);
}

export async function dismissInvitation(session: Session, messageId: string): Promise<void> {
  await apiFetch(session, `/inbox/${messageId}`, { method: "DELETE" });
}

/**
 * Connections and blocks live only on this device: the server cannot
 * filter for you without learning who contacts whom.
 *
 * Keyed by the sender's verified public key. (They used to be keyed by the
 * sender's friend code, which replaces itself the moment anyone uses it --
 * so a block stopped working almost immediately.)
 */
export interface Connection {
  publicKey: string;
  displayName: string;
  username?: string;
  state: "connected" | "blocked";
}

const CONNECTIONS_KEY = (userId: string) => `schedule-app:connections:${userId}`;

export function loadConnections(userId: string): Connection[] {
  try {
    const raw = localStorage.getItem(CONNECTIONS_KEY(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.flatMap(readConnection) : [];
  } catch {
    return [];
  }
}

/** Entries from the friend-code era have no public key and can't match
 * anything, so they are dropped. A name that can't be shown is replaced
 * rather than losing the entry, which may be a block. */
function readConnection(raw: Partial<Record<keyof Connection, unknown>> | null): Connection[] {
  if (typeof raw?.publicKey !== "string" || (raw.state !== "connected" && raw.state !== "blocked")) return [];
  const isName = (name: unknown): name is string =>
    typeof name === "string" && name.length > 0 && name.length <= MAX_PERSON_NAME_LENGTH;
  return [
    {
      ...raw,
      publicKey: raw.publicKey,
      state: raw.state,
      displayName: isName(raw.displayName) ? raw.displayName : "Unknown",
      username: isName(raw.username) ? raw.username : undefined,
    },
  ];
}

export function saveConnection(userId: string, connection: Connection): void {
  replaceConnection(userId, connection.publicKey, [connection]);
}

export function removeConnection(userId: string, publicKey: string): void {
  replaceConnection(userId, publicKey, []);
}

function replaceConnection(userId: string, publicKey: string, by: Connection[]): void {
  const others = loadConnections(userId).filter((c) => c.publicKey !== publicKey);
  try {
    localStorage.setItem(CONNECTIONS_KEY(userId), JSON.stringify([...others, ...by]));
  } catch {
    // Storage failures must not break the app.
  }
}

export function findConnection(userId: string, publicKey: string | null): Connection | null {
  if (!publicKey) return null;
  return loadConnections(userId).find((c) => c.publicKey === publicKey) ?? null;
}
