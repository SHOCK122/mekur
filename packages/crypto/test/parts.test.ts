import { describe, expect, it } from "vitest";
import { decryptPart, deriveFrom, encryptPart, fromBase64, generateSymmetricKey, toBase64 } from "../src/index.js";

describe("deriveFrom", () => {
  const key = generateSymmetricKey();
  it("gives the same each time, and something else for another key, place or purpose", () => {
    const made = deriveFrom(key, "file-1", "section-key");
    expect(deriveFrom(key, "file-1", "section-key")).toBe(made);
    const others = [
      deriveFrom(generateSymmetricKey(), "file-1", "section-key"),
      deriveFrom(key, "file-2", "section-key"),
      deriveFrom(key, "file-1", "section-tag"),
      key,
    ];
    expect(new Set([made, ...others]).size).toBe(5);
    expect(fromBase64(made)).toHaveLength(32);
    expect(fromBase64(deriveFrom(key, "file-1", "section-tag", 9))).toHaveLength(9);
  });

  it("stays as it is, as stored files depend on it", () => {
    const fixed = toBase64(new Uint8Array(32).fill(7));
    expect(deriveFrom(fixed, "file", "section-key")).toBe("bHv4xcASbzoaZaJPYCFhxQ0FaM8NtP6FixDUODiOYrg=");
  });

  it("refuses a key of another length", () => {
    expect(() => deriveFrom(toBase64(new Uint8Array(16)), "file", "section-key")).toThrow(/32 bytes/);
  });
});

describe("encryptPart", () => {
  const key = generateSymmetricKey();
  const size = (part: string) => fromBase64(part).length;
  const in512 = (needed: number) => Math.ceil(needed / 512) * 512;

  it("opens again, for any length around a step", () => {
    for (let n = 440; n < 540; n++) {
      const text = "é".repeat(n % 3) + "x".repeat(n);
      const part = encryptPart({ text }, key, in512);
      expect(size(part) % 512).toBe(0);
      expect(decryptPart(part, key)).toEqual({ text });
    }
  });

  it("is as long for little as for nothing, and never the same", () => {
    expect(size(encryptPart({}, key, in512))).toBe(512);
    expect(size(encryptPart({ text: "x".repeat(400) }, key, in512))).toBe(512);
    expect(size(encryptPart({}, key, () => 1024))).toBe(1024);
    expect(() => encryptPart({ text: "x".repeat(400) }, key, () => 400)).toThrow(/fit/);
    expect(encryptPart({}, key, in512)).not.toBe(encryptPart({}, key, in512));
  });

  it("doesn't open with another key, or once it was changed", () => {
    const part = encryptPart({ a: 1 }, key, in512);
    expect(() => decryptPart(part, generateSymmetricKey())).toThrow();
    for (const at of [0, 30, 300, 511]) {
      const bytes = fromBase64(part);
      bytes[at]! ^= 1;
      expect(() => decryptPart(toBase64(bytes), key)).toThrow();
    }
    expect(() => decryptPart("", key)).toThrow();
  });
});
