import { z } from "zod";

// guid, not uuid: any id Postgres can cast is let through, as zod 3 did.
// Zod 4's uuid also checks the RFC 9562 version and variant digits.
const uuidSchema = z.guid();

/**
 * Validates a UUID path parameter before it reaches the database.
 *
 * Without this, a malformed id (e.g. /events/not-a-uuid) reaches Postgres,
 * which throws on the invalid uuid cast, and that surfaces as an
 * unhandled 500 -- both the wrong status code (the resource simply isn't
 * there, which is a 404) and a small information leak about internals.
 */
export function isValidUuid(value: string): boolean {
  return uuidSchema.safeParse(value).success;
}
