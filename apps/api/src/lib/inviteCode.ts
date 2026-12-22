import { randomBytes, createHash } from "node:crypto";

/**
 * Invite codes for REGISTRATION_MODE=invite.
 *
 * 20 characters from Crockford's base32 alphabet (no I, L, O or U, so a
 * code read aloud or copied by hand survives) is 100 random bits. With
 * registration behind the tight auth rate limit, guessing one isn't
 * practical. Only the hash is stored, like capability tokens.
 */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 20;

export function generateInviteCode(): string {
  // 256 is a multiple of 32, so `byte & 31` is uniform over the alphabet.
  const chars = Array.from(randomBytes(CODE_LENGTH), (byte) => ALPHABET[byte & 31]).join("");
  return chars.match(/.{4}/g)!.join("-");
}

/** Accepts a code however it was typed: any case, with or without the
 * dashes or spaces, and with the letters Crockford base32 reads as digits
 * (O as 0, I and L as 1). */
export function normalizeInviteCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

export function hashInviteCode(code: string): string {
  return createHash("sha256").update(normalizeInviteCode(code), "utf8").digest("base64");
}

/** A short random name for a code, shown next to it at creation and in
 * listings. Not derived from the code, so it reveals nothing about it. */
export function generateInviteLabel(): string {
  return randomBytes(4).toString("hex");
}
