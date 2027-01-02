import { decryptEnvelope, encryptEnvelope } from "@schedule-app/crypto";
import type { EncryptedEnvelope } from "@schedule-app/shared";
import { apiFetch, ApiError } from "./http.js";
import { newEventKey, type ItemAccess } from "./keyring.js";
import type { Session } from "./session.js";

/** Storing the check-off files. To the server each is an item like any
 * other. */

export interface Stored {
  nonce: string;
  savedAt: number;
  /** Undefined when it can't be decrypted. */
  contents: unknown;
}

export const savedTime = (updatedAt: unknown) => Date.parse(String(updatedAt)) || 0;

/**
 * When a version was saved, as far as that can be believed. The file keeps
 * the latest time it was given for good, so a server clock that is far ahead
 * for a moment would make every later change late. A day beyond both the file
 * and this device is taken for that.
 */
export function believable(savedAt: number, contents: unknown): number {
  const { clock } = (contents ?? {}) as { clock?: unknown };
  const known = Math.max(Date.now(), typeof clock === "number" ? clock : 0);
  return savedAt > known + 24 * 3_600_000 ? known : savedAt;
}

export async function createItem(session: Session, contents: unknown): Promise<ItemAccess> {
  const eventKey = newEventKey();
  // The same key id as an event's, so nothing in the database marks it.
  const { event, viewToken, editToken } = await apiFetch(session, "/events", {
    method: "POST",
    body: { envelope: encryptEnvelope(contents, eventKey, "event") },
  });
  return { eventId: event.id, viewToken, editToken, eventKey };
}

/** Null when it no longer exists. */
export async function readItem(session: Session, item: ItemAccess): Promise<Stored | null> {
  let event: { envelope: EncryptedEnvelope; updatedAt: string };
  try {
    event = (await apiFetch(session, `/events/${item.eventId}`, { capability: item.viewToken })).event;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
  const stored = { nonce: event.envelope.nonce, savedAt: savedTime(event.updatedAt) };
  try {
    const contents = decryptEnvelope(event.envelope, item.eventKey);
    return { ...stored, savedAt: believable(stored.savedAt, contents), contents };
  } catch {
    return { ...stored, contents: undefined };
  }
}

/** For what nothing points to. A leftover takes room and does no harm. */
export async function removeItem(session: Session, item: ItemAccess): Promise<void> {
  await apiFetch(session, `/events/${item.eventId}`, { method: "DELETE", capability: item.editToken }).catch(() => {});
}

/** Saves it if `nonce` is still the stored version, and returns when that
 * was and the new nonce. Null if it isn't, or if it no longer exists.
 * Without `nonce` it is for one that nobody else knows yet. */
export async function saveItem(
  session: Session,
  item: ItemAccess,
  contents: unknown,
  nonce?: string
): Promise<{ savedAt: number; nonce: string } | null> {
  const envelope = encryptEnvelope(contents, item.eventKey, "event");
  try {
    const { event } = await apiFetch(session, `/events/${item.eventId}`, {
      method: "PUT",
      capability: item.editToken,
      body: { envelope, expectedNonce: nonce },
    });
    return { savedAt: believable(savedTime(event.updatedAt), contents), nonce: envelope.nonce };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 409 || err.status === 404)) return null;
    throw err;
  }
}
