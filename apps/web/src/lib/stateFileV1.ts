import { fromText } from "./stateFilePack.js";

/**
 * Reads what the first version of the check-off file held (stateFile.ts).
 * It had whole ids, and 2 bits for each day. Saving turns it into today's.
 */

type Fields = Record<string, unknown>;

/** Nothing here is checked yet. */
export interface OldContents {
  /** `codes` has one for each day of `year`. */
  years: { item: unknown; person: unknown; track: unknown; year: number; codes: Uint8Array }[];
  /** What isn't kept by day, the oldest first. */
  listed: { item: unknown; person: unknown; occurrence: unknown; code: unknown }[];
  log: Record<"id" | "item" | "occurrence" | "person" | "by" | "state" | "time" | "count" | "device", unknown>[];
}

const objects = (items: unknown): Fields[] =>
  (Array.isArray(items) ? items : []).filter((item) => typeof item === "object" && item !== null);

const STATES = ["none", "done", "dismissed"];

/** Someone who was left out is `me`. */
export function readV1(contents: Fields, me: string): OldContents {
  const found: OldContents = { years: [], listed: [], log: [] };
  const seen = new Set<unknown>();
  for (const { item, tracks, list, log } of objects(contents.sections)) {
    // A second one for the same item was never used.
    if (seen.has(item)) continue;
    seen.add(item);
    for (const { p: person = me, t: track, y } of objects(tracks)) {
      for (const [year, value] of Object.entries(y ?? {})) {
        const bytes = fromText(value);
        if (!bytes || bytes.length > 92 || !/^\d{4}$/.test(year)) continue;
        const codes = Uint8Array.from({ length: bytes.length * 4 }, (_, day) => (bytes[day >> 2]! >> ((day & 3) * 2)) & 3);
        found.years.push({ item, person, track, year: Number(year), codes });
      }
    }
    for (const { p: person = me, o: occurrence = "", s: code } of objects(list)) {
      found.listed.push({ item, person, occurrence, code });
    }
    for (const { i: id, p: person = me, b: by = me, o: occurrence = "", s, t: time, n: count = 0, d } of objects(log)) {
      const device = d ?? String(id).split(".")[0];
      found.log.push({ id, item, occurrence, person, by, state: STATES[s as number], time, count, device });
    }
  }
  return found;
}
