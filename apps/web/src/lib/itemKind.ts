/**
 * What a keyring entry, an invitation or an event code is for. All three
 * have it inside the encryption, so the server doesn't learn it.
 *
 * An event never has one, as before kinds existed. Every other kind gets a
 * name, and versions that don't know it leave the thing alone.
 */
export interface HasItemKind {
  itemKind?: unknown;
}

/** Whether it is for an event, the only kind this version knows. If not,
 * only a newer version may read, change or remove it. */
export function isForEvent(thing: unknown): boolean {
  return typeof thing === "object" && thing !== null && (thing as HasItemKind).itemKind === undefined;
}
