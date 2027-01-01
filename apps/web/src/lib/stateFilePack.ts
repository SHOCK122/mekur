/** The packed parts of the check-off file (stateFile.ts): numbers of any
 * size, one after another, as base64. */

/** Most bytes of a number: enough for 2^53. */
const MAX_BYTES = 8;

export const toText = (bytes: ArrayLike<number>): string => {
  let text = "";
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]!);
  return btoa(text);
};

/** Null for what isn't base64. */
export function fromText(text: unknown): Uint8Array | null {
  if (typeof text !== "string") return null;
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export class Packer {
  private readonly bytes: number[] = [];

  /** 7 bits in each byte, the lowest first. The eighth says that more follow. */
  number(value: number): void {
    while (value >= 128) {
      this.bytes.push((value % 128) | 128);
      value = Math.floor(value / 128);
    }
    this.bytes.push(value);
  }
  /** One that can be negative: small ones stay small. */
  signed(value: number): void {
    this.number(value < 0 ? -2 * value - 1 : 2 * value);
  }
  raw(bytes: Iterable<number>): void {
    for (const byte of bytes) this.bytes.push(byte);
  }
  text(value: string): void {
    const bytes = new TextEncoder().encode(value);
    this.number(bytes.length);
    this.raw(bytes);
  }
  toString(): string {
    return toText(this.bytes);
  }
}

/** Throws at the end, and for a number that can't be right. */
export class Unpacker {
  private at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.at >= this.bytes.length;
  }
  raw(length: number): Uint8Array {
    if (length > this.bytes.length - this.at) throw new RangeError("Cut off");
    return this.bytes.subarray(this.at, (this.at += length));
  }
  number(): number {
    let value = 0;
    for (let i = 0; i < MAX_BYTES; i++) {
      const byte = this.raw(1)[0]!;
      value += (byte & 127) * 128 ** i;
      if (byte < 128) {
        if (!Number.isSafeInteger(value)) break;
        return value;
      }
    }
    throw new RangeError("Not a number");
  }
  signed(): number {
    const value = this.number();
    return value % 2 === 1 ? -(value + 1) / 2 : value / 2;
  }
  text(): string {
    return new TextDecoder().decode(this.raw(this.number()));
  }
}
