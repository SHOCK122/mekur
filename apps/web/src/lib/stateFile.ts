/**
 * The file that remembers what was checked off (docs/plans/checkoffs.md).
 *
 * Only its contents are handled here: reading, changing, and keeping it
 * small. Nothing here uses the network, the device's storage or its clock.
 *
 * Each file has one line of versions: a save is refused unless it is based
 * on the newest one. So a device never merges two files. It takes the newest
 * and applies its own changes to it, with the same result whichever device
 * goes first.
 *
 * Decrypted content isn't trusted, and newer versions add to it. What can't
 * be used is skipped. Fields and parts that aren't known are kept when the
 * file is saved. A change to what is inside a packed text needs a new FORMAT.
 */

import { randomBytes, shortHash, toBase64 } from "@schedule-app/crypto";
import { fromText, Packer, toText, Unpacker } from "./stateFilePack.js";
import { readV1 } from "./stateFileV1.js";

export type CheckState = "none" | "done" | "dismissed";

/** Whose file it is, in a private file. Not written out, to save room. */
export const ME = "me";

export interface Change {
  /** Unique, so that a change applied twice counts once. One from `changeId`
   * takes the least room. */
  id: string;
  item: string;
  /** Which occurrence. "" for an item without a repeat. An occurrence on a
   * day is `dayKey(...)`, and one of a repeat by the hour or minute
   * `timeKey(...)`. Anything else, such as an entry of a list, is known by a
   * fingerprint, like an item without a repeat. */
  occurrence: string;
  /** Whose state it is, and who changed it. */
  person: string;
  by: string;
  state: CheckState;
  /** When, from a hybrid logical clock (see `nextStamp`). */
  time: number;
  count: number;
  device: string;
}
export type Stamp = Pick<Change, "time" | "count">;

type Fields = Record<string, unknown>;

/** One repeat of an item, for one person. Each of its times of day is another
 * one. `track` tells them apart. */
interface Series {
  /** All of them in one text (see `seriesOf`). */
  key: string;
  item: string;
  track: string;
  person: string;
}
interface Row extends Series {
  raw: Fields;
  /** The code of each day of a year (see CODES). */
  years: Map<number, Uint8Array>;
  /** The same for a repeat by the hour or minute, by `timeKey`'s index. The
   * newest is last. */
  times: Map<number, number>;
}
/** Items without a repeat and entries of lists, by their fingerprint. */
interface Group {
  raw: Fields;
  /** In which they were last changed. Null for those from before that was
   * kept, which count as the oldest. */
  year: number | null;
  codes: Map<string, number>;
}
/** What a state belongs to. */
interface Place {
  /** Unique in this file. Without a series it is the fingerprint. */
  key: string;
  series: Series | null;
  /** Of a series: the day, counted from 1970, or `timeKey`'s index. */
  at: number;
}
/** A change, as the file holds it. */
interface Entry extends Pick<Change, "id" | "by" | "state" | "time" | "count" | "device"> {
  place: Place;
}

/** Where older history went: another item, read only when it is needed. */
export interface Archive {
  eventId: string;
  viewToken: string;
  editToken: string;
  eventKey: string;
  years: number[];
  /** Whether it has items that aren't kept by day. */
  lists: boolean;
}

export interface StateFile {
  raw: Fields;
  revision: number;
  /** The latest time the server is known to have had. No change in the file
   * can be later than that. */
  clock: number;
  /** The time of the newest change that is only in the history now. A change
   * from before it is late: nothing tells what it came after. */
  foldedUntil: number;
  /** Part of every fingerprint. The same for as long as the file exists. */
  salt: string;
  rows: Map<string, Row>;
  /** The oldest first. */
  once: Group[];
  log: Map<string, Entry>;
  /** The last change in the log for each place. */
  latest: Map<string, Entry>;
  archives: Archive[];
  /** What couldn't be read, by field. */
  odd: { repeats: unknown[]; once: unknown[]; archives: unknown[] };
}

const FORMAT = 2;
/** How long changes stay in the log, with the time they were made. */
export const LOG_MS = 30 * 24 * 3_600_000;
export const MAX_LOG = 1000;
/** Most occurrences that are kept of a repeat by the hour or minute, for each
 * person. The oldest go: last month says little. */
export const MAX_LISTED = 200;
/** Most bytes of JSON: an item holds 128 KB of base64, encryption included. */
export const MAX_FILE_BYTES = 96 * 1024 - 64;
/** Old history moves on until the file is this small, so that it doesn't
 * have to with every save. */
const ROOMY_BYTES = 64 * 1024;

const DAY_MS = 86_400_000;
/** Bytes of a fingerprint. Two of 5,000 are the same about once in 20
 * million files. */
const PRINT_BYTES = 6;
const SALT_BYTES = 9;

/** The file was written by a version with another format. Saving it from
 * here could lose what that version put in it. */
export class NewerFileError extends Error {
  constructor() {
    super("Your check-offs were saved by a newer version of the app. Reload the page to update it.");
    this.name = "NewerFileError";
  }
}

// --- Which occurrence ------------------------------------------------------

/**
 * The occurrence on a local day, `YYYY-MM-DD`. `track` tells apart what can
 * happen more than once a day, such as "09:00". Its place in the file follows
 * from the date alone, so nothing has to walk the series from its start.
 */
export function dayKey(date: string, track: string): string {
  return `${date}@${track}`;
}

/** An occurrence of a repeat by the hour or minute. */
export function timeKey(era: number, index: number): string {
  return `${era}~${index.toString(36)}`;
}

/** Of a track of `timeKey`. */
const isByTime = (track: string) => /^\d+~$/.test(track);
/** So that the difference of two is still exact. */
const MAX_AT = 2 ** 52;

const dateOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const dayOf = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
/** The year of a day, and which day of it. */
function inYear(day: number): { year: number; index: number } {
  const year = new Date(day * DAY_MS).getUTCFullYear();
  return { year, index: day - dayOf(`${String(year).padStart(4, "0")}-01-01`) };
}

function parseOccurrence(occurrence: string): { track: string; at: number } | null {
  const day = /^(\d{4}-\d\d-\d\d)@(.+)$/s.exec(occurrence);
  if (day && !isByTime(day[2]!)) {
    const at = dayOf(day[1]!);
    // "2027-02-30" is another day, or none.
    return Number.isNaN(at) || dateOf(at) !== day[1] ? null : { track: day[2]!, at };
  }
  const time = /^(\d+~)(-?[0-9a-z]+)$/.exec(occurrence);
  const at = time ? parseInt(time[2]!, 36) : NaN;
  return Math.abs(at) < MAX_AT && at.toString(36) === time![2] ? { track: time![1]!, at } : null;
}
const occurrenceAt = (track: string, at: number) => (isByTime(track) ? track + at.toString(36) : dayKey(dateOf(at), track));

function placeIn({ salt }: StateFile, item: string, occurrence: string, person: string): Place {
  const key = JSON.stringify([item, occurrence, person]);
  const found = parseOccurrence(occurrence);
  if (!found) return { key: shortHash(salt, key, PRINT_BYTES), series: null, at: 0 };
  return { key, series: seriesOf(item, found.track, person), at: found.at };
}

// --- Reading and writing ---------------------------------------------------

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 200;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTime = (value: unknown): value is number => isCount(value) && value < MAX_AT;
const isState = (value: unknown): value is CheckState => value === "none" || value === "done" || value === "dismissed";
const isSalt = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9+/]{12}$/.test(value);
/** `items` as `read` makes them, and those it can't read. */
function sort<T>(items: unknown, read: (item: Fields) => T | null): [T[], unknown[]] {
  const good: T[] = [];
  const odd: unknown[] = [];
  for (const item of Array.isArray(items) ? items : []) {
    const result = isObject(item) ? read(item) : null;
    if (result === null) odd.push(item);
    else good.push(result);
  }
  return [good, odd];
}
const orNothing = (items: unknown[]) => (items.length > 0 ? items : undefined);

/** 3 is "not done, whatever the older file says", and otherwise the same as
 * 0. */
const CODES: Record<CheckState, number> = { none: 0, done: 1, dismissed: 2 };
const NOT_DONE_ANY_MORE = 3;
const stateOfCode = (code: number): CheckState => (code === 1 ? "done" : code === 2 ? "dismissed" : "none");
const isCode = (value: unknown): value is number => value === 1 || value === 2 || value === 3;
/** The fields for each code. The last two are rare. */
const FIELDS = [["done", 1], ["dismissed", 2], ["undone", 3]] as const;
const isField = (name: string) => FIELDS.some(([field]) => field === name);

const DAYS = 366;
/** For each code, a bit for each day as text. Undefined when it has none. */
function writeDays(codes: Uint8Array): (string | undefined)[] {
  const bits = FIELDS.map(() => new Uint8Array(Math.ceil(DAYS / 8)));
  const ends = FIELDS.map(() => 0);
  for (let day = 0; day < codes.length; day++) {
    const i = codes[day]! - 1;
    if (i < 0) continue;
    bits[i]![day >> 3]! |= 1 << (day & 7);
    ends[i] = (day >> 3) + 1;
  }
  return bits.map((one, i) => (ends[i] === 0 ? undefined : toText(one.subarray(0, ends[i]))));
}
function readDays(value: unknown): Uint8Array | null {
  const bits = typeof value === "string" && value.length <= 64 ? fromText(value) : null;
  return bits && bits.length <= Math.ceil(DAYS / 8) ? bits : null;
}
const isYearOfDays = (year: string, value: unknown) => /^\d{4}$/.test(year) && readDays(value) !== null;

const seriesOf = (item: string, track: string, person: string): Series => ({
  key: JSON.stringify([item, track, person]),
  item,
  track,
  person,
});

function readRow(raw: Fields): Row | null {
  const { item, track, person = ME, times } = raw;
  if (![item, track, person].every(isText) || !(times === undefined || typeof times === "string")) return null;
  const row: Row = { raw, ...seriesOf(item as string, track as string, person as string), years: new Map(), times: new Map() };
  for (const [field, code] of FIELDS) {
    const years = raw[field];
    if (years === undefined) continue;
    if (!isObject(years)) return null;
    for (const [year, value] of Object.entries(years)) {
      if (!isYearOfDays(year, value)) continue;
      const bits = readDays(value)!;
      const codes = yearIn(row, Number(year));
      for (let day = 0; day < Math.min(DAYS, bits.length * 8); day++) if (bits[day >> 3]! & (1 << (day & 7))) codes[day] = code;
    }
  }
  for (const text of times ? times.split(" ") : []) {
    const [at, code = "1"] = text.split(":") as [string, string?];
    const found = parseOccurrence(`0~${at}`);
    if (found && isCode(Number(code))) row.times.set(found.at, Number(code));
  }
  return row;
}
function yearIn(row: Row, year: number): Uint8Array {
  let codes = row.years.get(year);
  if (!codes) row.years.set(year, (codes = new Uint8Array(DAYS)));
  return codes;
}
function writeRow({ raw, item, track, person, years, times }: Row): Fields {
  const written: Fields = { ...raw, item, track, person: person === ME ? undefined : person };
  const texts = [...years].map(([year, codes]) => [String(year).padStart(4, "0"), writeDays(codes)] as const);
  for (const [field, code] of FIELDS) {
    // Years that couldn't be read stay as they are.
    const all = Object.entries((raw[field] as Fields | undefined) ?? {}).filter(([year, value]) => !isYearOfDays(year, value));
    for (const [year, text] of texts) if (text[code - 1]) all.push([year, text[code - 1]]);
    written[field] = all.length > 0 ? Object.fromEntries(all) : undefined;
  }
  written.times = [...times].map(([at, code]) => at.toString(36) + (code === 1 ? "" : `:${code}`)).join(" ") || undefined;
  return written;
}
/** Nothing would be lost without it. */
function isEmptyRow({ raw, years, times }: Row): boolean {
  if (times.size > 0 || [...years.values()].some((codes) => codes.some((code) => code !== 0))) return false;
  return Object.entries(raw).every(([field, value]) =>
    isField(field) ? Object.entries((value ?? {}) as Fields).every(([year, text]) => isYearOfDays(year, text)) : ["item", "track", "person", "times"].includes(field)
  );
}

/** Characters of a fingerprint. 6 bytes need no padding, so a text can be
 * cut and sorted as it is. */
const PRINT_LENGTH = (PRINT_BYTES / 3) * 4;
function readGroup(raw: Fields): Group | null {
  const { year } = raw;
  if (!(year === undefined || isCount(year))) return null;
  const codes = new Map<string, number>();
  for (const [field, code] of FIELDS) {
    const prints = raw[field] ?? "";
    if (typeof prints !== "string" || prints.length % PRINT_LENGTH !== 0 || !/^[A-Za-z0-9+/]*$/.test(prints)) return null;
    for (let i = 0; i < prints.length; i += PRINT_LENGTH) codes.set(prints.slice(i, i + PRINT_LENGTH), code);
  }
  return { raw, year: year ?? null, codes };
}
function writeGroup({ raw, year, codes }: Group): Fields {
  const all = [...codes].sort(([a], [b]) => (a < b ? -1 : 1));
  // Sorted, so that their order says nothing about when.
  const prints = (code: number) => all.filter(([, one]) => one === code).map(([print]) => print).join("") || undefined;
  return { ...raw, year: year ?? undefined, ...Object.fromEntries(FIELDS.map(([field, code]) => [field, prints(code)])) };
}

function readArchive(raw: Fields): Archive | null {
  const { eventId, viewToken, editToken, eventKey, years, lists } = raw;
  if (![eventId, viewToken, editToken, eventKey].every(isText) || !Array.isArray(years) || !years.every(isCount)) return null;
  return { ...raw, eventId, viewToken, editToken, eventKey, years, lists: lists === true } as Archive;
}

/** A change as it was kept on a device, or null when it can't be used. */
export function readChange(raw: unknown): Change | null {
  if (!isObject(raw)) return null;
  const { id, item, occurrence, person, by, state, time, count, device } = raw;
  if (![id, item, person, by, device].every(isText) || !(occurrence === "" || isText(occurrence))) return null;
  if (!isState(state) || !isTime(time) || !isCount(count)) return null;
  return { id, item, occurrence, person, by, state, time, count, device } as Change;
}

/**
 * The id of a change. The device and the time already tell most changes
 * apart. `tab` is a random number that each tab picks, below 65,536, for two
 * that change something in the same millisecond.
 */
export function changeId(device: string, { time, count }: Stamp, tab: number): string {
  return [device, time.toString(36), count.toString(36), tab.toString(36)].join(".");
}
function parseId(id: string, device: string): (Stamp & { tab: number }) | null {
  if (!id.startsWith(`${device}.`)) return null;
  const [time, count, tab] = id.slice(device.length + 1).split(".").map((part) => parseInt(part, 36)) as [number, number, number];
  if (!isTime(time) || !isCount(count) || !isCount(tab) || tab > 0xffff) return null;
  return changeId(device, { time, count }, tab) === id ? { time, count, tab } : null;
}

// What follows in an entry of the log, besides what each one has.
const HAS_OFFSET = 1;
const HAS_COUNT = 2;
/** Its clock was wrong: the time and count that it was made with. */
const WAS_CORRECTED = 4;
/** From the first format. */
const HAS_OWN_ID = 8;
/** Changed by someone else than the file's owner. */
const HAS_BY = 16;

/**
 * The log, sorted by time. For each change: its state and which repeat; what
 * follows and which device; the ms since the one before; its tab. That is
 * about 8 bytes. What doesn't repeat has its fingerprint.
 */
function writeLog(file: StateFile, rows: readonly Row[]): { log?: string; devices?: string[]; people?: string[] } {
  if (file.log.size === 0) return {};
  const places = new Map(rows.map(({ key }, i) => [key, i + 1]));
  const devices = new Map<string, number>();
  const people = new Map<string, number>();
  const numberOf = (known: Map<string, number>, name: string) => {
    if (!known.has(name)) known.set(name, known.size);
    return known.get(name)!;
  };
  const pack = new Packer();
  let last = 0;
  for (const { id, place, by, state, time, count, device } of [...file.log.values()].sort(compare)) {
    const { series, at } = place;
    const offset = series ? at - (isByTime(series.track) ? time : Math.floor(time / DAY_MS)) : 0;
    const made = parseId(id, device);
    const corrected = made !== null && (made.time !== time || made.count !== count);
    const flags =
      (offset === 0 ? 0 : HAS_OFFSET) |
      (count === 0 ? 0 : HAS_COUNT) |
      (corrected ? WAS_CORRECTED : 0) |
      (made ? 0 : HAS_OWN_ID) |
      (by === ME ? 0 : HAS_BY);
    pack.number(CODES[state] + 4 * (series ? places.get(series.key)! : 0));
    pack.number(flags + 32 * numberOf(devices, device));
    pack.number(time - last);
    last = time;
    if (offset !== 0) pack.signed(offset);
    if (count !== 0) pack.number(count);
    if (corrected) {
      pack.signed(made.time - time);
      pack.number(made.count);
    }
    if (made) pack.raw([made.tab >> 8, made.tab & 255]);
    else {
      const short = id.startsWith(`${device}.`);
      pack.number(short ? 1 : 0);
      pack.text(short ? id.slice(device.length + 1) : id);
    }
    if (by !== ME) pack.number(numberOf(people, by));
    if (!series) pack.raw(fromText(place.key)!);
  }
  return { log: pack.toString(), devices: [...devices.keys()], people: people.size > 0 ? [...people.keys()] : undefined };
}

/** What comes after damage is skipped. `rows` are in the order of the file,
 * with null for one that can't be read. */
function readLog(file: StateFile, rows: readonly (Row | null)[]): void {
  const { log, devices, people } = file.raw;
  const names = (list: unknown) => (Array.isArray(list) ? list : []);
  const pack = new Unpacker(fromText(log) ?? new Uint8Array());
  let time = 0;
  try {
    while (!pack.done) {
      const first = pack.number();
      const second = pack.number();
      const has = (flag: number) => (second & flag) !== 0;
      const device: unknown = names(devices)[Math.floor(second / 32)];
      time += pack.number();
      if (!isTime(time)) return;
      const offset = has(HAS_OFFSET) ? pack.signed() : 0;
      const count = has(HAS_COUNT) ? pack.number() : 0;
      const made = has(WAS_CORRECTED) ? { time: time + pack.signed(), count: pack.number() } : { time, count };
      let id: string;
      if (has(HAS_OWN_ID)) id = (pack.number() === 1 ? `${String(device)}.` : "") + pack.text();
      else {
        const [high, low] = pack.raw(2) as unknown as [number, number];
        id = changeId(String(device), made, high * 256 + low);
      }
      const by: unknown = has(HAS_BY) ? names(people)[pack.number()] : ME;
      const row = first < 4 ? null : rows[Math.floor(first / 4) - 1];
      const print = first < 4 ? toText(pack.raw(PRINT_BYTES)) : "";
      const state = first % 4 === 3 ? null : stateOfCode(first % 4);
      if (!isText(device) || !isText(by) || state === null || row === undefined || (first >= 4 && !row)) continue;
      const place = row ? placeOfRow(row, time, offset) : { key: print, series: null, at: 0 };
      if (place) put(file, { id, place, by, state, time, count, device });
    }
  } catch {
    // Cut off, or not a log.
  }
}
function placeOfRow(row: Row, time: number, offset: number): Place | null {
  const { item, track, person } = row;
  const at = (isByTime(track) ? time : Math.floor(time / DAY_MS)) + offset;
  const limit = isByTime(track) ? MAX_AT : dayOf("9999-12-31") + 1;
  if (!(at < limit && at >= (isByTime(track) ? -MAX_AT : dayOf("0000-01-01")))) return null;
  return { key: JSON.stringify([item, occurrenceAt(track, at), person]), series: { key: row.key, item, track, person }, at };
}

/** `salt` is for a file that has none yet. Two that are compared need the
 * same one. */
export function emptyFile(salt = toBase64(randomBytes(SALT_BYTES))): StateFile {
  return {
    raw: {},
    revision: 0,
    clock: 0,
    foldedUntil: -1,
    salt,
    rows: new Map(),
    once: [],
    log: new Map(),
    latest: new Map(),
    archives: [],
    odd: { repeats: [], once: [], archives: [] },
  };
}

/** A salt that every device makes the same way from the file's own key. */
export const saltFrom = (eventKey: string) => shortHash("", `check-offs:${eventKey}`, SALT_BYTES);

/**
 * The file as it was decrypted. `savedAt` is when the server stored this
 * version. A change in it can't have been made later than that, so a time
 * that is later came from a wrong clock, and becomes that moment. Every
 * device that reads this version does the same, and a change made after
 * seeing it always wins.
 */
export function readFile(contents: unknown, savedAt: number, salt?: string): StateFile {
  const file = emptyFile(salt);
  if (!isObject(contents)) return file;
  if (typeof contents.v === "number" && contents.v > FORMAT) throw new NewerFileError();
  const { sections: _, ...known } = contents;
  const isOld = contents.v !== FORMAT;
  file.raw = isOld ? known : contents;
  file.revision = isCount(contents.revision) ? contents.revision : 0;
  // Never back, in case the server's own clock is wrong for a while.
  file.clock = Math.max(isTime(contents.clock) ? contents.clock : 0, savedAt);
  file.foldedUntil = isTime(contents.foldedUntil) ? contents.foldedUntil : -1;
  [file.archives, file.odd.archives] = sort(contents.archives, readArchive);
  if (isOld) convert(file, contents);
  else {
    if (isSalt(contents.salt)) file.salt = contents.salt;
    const rows = (Array.isArray(contents.repeats) ? contents.repeats : []).map((raw: unknown) => {
      const row = isObject(raw) ? readRow(raw) : null;
      // A second one for the same repeat isn't used, but it is kept.
      if (!row || file.rows.has(row.key)) {
        file.odd.repeats.push(raw);
        return null;
      }
      file.rows.set(row.key, row);
      return row;
    });
    [, file.odd.once] = sort(contents.once, (raw) => {
      const group = readGroup(raw);
      if (!group || file.once.some(({ year }) => year === group.year)) return null;
      file.once.push(group);
      return group;
    });
    sortGroups(file);
    readLog(file, rows);
  }
  capTimes(file);
  return file;
}

/** From the first format. */
function convert(file: StateFile, contents: Fields): void {
  const { years, listed, log } = readV1(contents, ME);
  for (const { item, person, track, year, codes } of years) {
    if (!isText(item) || !isText(person) || !isText(track)) continue;
    // What comes after the last day of the year means nothing.
    const days = inYear(dayOf(`${String(year).padStart(4, "0")}-12-31`)).index + 1;
    yearIn(rowIn(file, seriesOf(item, track, person)), year).set(codes.subarray(0, days));
  }
  for (const { item, person, occurrence, code } of listed) {
    if (!isText(item) || !isText(person) || !isCode(code) || !(occurrence === "" || isText(occurrence))) continue;
    setHistory(file, placeIn(file, item, occurrence, person), code, null);
  }
  for (const entry of log) {
    const change = readChange(entry);
    if (change) put(file, entryFor(file, change));
  }
}

function capTimes(file: StateFile): void {
  const { clock } = file;
  const early: Entry[] = [];
  let count = -1;
  file.foldedUntil = Math.min(file.foldedUntil, clock);
  for (const entry of file.log.values()) {
    if (entry.time > clock) early.push(entry);
    else if (entry.time === clock) count = Math.max(count, entry.count);
  }
  // They keep their order among each other, and stay later than the rest.
  for (const entry of early.sort(compare)) Object.assign(entry, { time: clock, count: ++count });
}

/** What to encrypt. */
export function writeFile(file: StateFile): Fields {
  const logged = new Set([...file.log.values()].map(({ place }) => place.series?.key));
  const rows = [...file.rows.values()].filter((row) => logged.has(row.key) || !isEmptyRow(row));
  return {
    ...file.raw,
    v: FORMAT,
    revision: file.revision,
    clock: file.clock,
    foldedUntil: file.foldedUntil < 0 ? undefined : file.foldedUntil,
    salt: file.salt,
    archives: orNothing([...file.archives, ...file.odd.archives]),
    // The log counts on their order.
    repeats: orNothing([...rows.map(writeRow), ...file.odd.repeats]),
    once: orNothing([...file.once.filter((group) => !isEmptyGroup(group)).map(writeGroup), ...file.odd.once]),
    devices: undefined,
    people: undefined,
    log: undefined,
    ...writeLog(file, rows),
  };
}

export function fileSize(file: StateFile): number {
  return new TextEncoder().encode(JSON.stringify(writeFile(file))).length;
}

// --- State -----------------------------------------------------------------

/** Later changes come after earlier ones, the same way on every device. */
function compare(a: Omit<Entry, "place">, b: Omit<Entry, "place">): number {
  const text = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return a.time - b.time || a.count - b.count || text(a.device, b.device) || text(a.id, b.id);
}

/** The time for a change made now, after all that this device has seen: a
 * slow clock can't undo what the person saw before making it. */
export function nextStamp(now: number, file: StateFile, waiting: readonly Stamp[]): Stamp {
  let last: Stamp = { time: -1, count: 0 };
  const see = (stamp: Stamp) => {
    if (stamp.time > last.time || (stamp.time === last.time && stamp.count > last.count)) last = stamp;
  };
  // Later than what was folded: a change from that very moment is late.
  see({ time: file.foldedUntil + 1, count: 0 });
  for (const entry of file.log.values()) see(entry);
  waiting.forEach(see);
  return now > last.time ? { time: now, count: 0 } : { time: last.time, count: last.count + 1 };
}

function historyCode(file: StateFile, { key, series, at }: Place): number {
  if (!series) return file.once.find(({ codes }) => codes.has(key))?.codes.get(key) ?? 0;
  const row = file.rows.get(series.key);
  if (isByTime(series.track)) return row?.times.get(at) ?? 0;
  const { year, index } = inYear(at);
  return row?.years.get(year)?.[index] ?? 0;
}

/** `year` is when it was changed, for what doesn't repeat. */
function setHistory(file: StateFile, { key, series, at }: Place, code: number, year: number | null): void {
  if (!series) {
    for (const { codes } of file.once) codes.delete(key);
    if (code !== 0) groupIn(file, year).codes.set(key, code);
    return;
  }
  const row = rowIn(file, series);
  if (!isByTime(series.track)) {
    const day = inYear(at);
    yearIn(row, day.year)[day.index] = code;
    return;
  }
  // The newest is last, so that the oldest goes first.
  row.times.delete(at);
  if (code !== 0) row.times.set(at, code);
  if (row.times.size > MAX_LISTED) row.times.delete(row.times.keys().next().value!);
}

function rowIn(file: StateFile, series: Series): Row {
  const { key, item, track, person } = series;
  let row = file.rows.get(key);
  if (!row) file.rows.set(key, (row = { raw: {}, key, item, track, person, years: new Map(), times: new Map() }));
  return row;
}
function groupIn(file: StateFile, year: number | null): Group {
  let group = file.once.find((one) => one.year === year);
  if (!group) {
    file.once.push((group = { raw: {}, year, codes: new Map() }));
    sortGroups(file);
  }
  return group;
}
const sortGroups = (file: StateFile) => file.once.sort((a, b) => (a.year ?? -1) - (b.year ?? -1));
const isEmptyGroup = ({ raw, codes }: Group) =>
  codes.size === 0 && Object.keys(raw).every((field) => field === "year" || isField(field));

function covers({ years, lists }: Pick<Archive, "years" | "lists">, where: Pick<Place, "at"> & { track?: string }): boolean {
  return where.track === undefined || isByTime(where.track) ? lists : years.includes(inYear(where.at).year);
}
const coversPlace = (archive: Pick<Archive, "years" | "lists">, { series, at }: Place) => covers(archive, { track: series?.track, at });

/** The older files that may have something about this occurrence. */
export function archivesFor(file: StateFile, occurrence: string): Archive[] {
  if (file.archives.length === 0) return [];
  const where = parseOccurrence(occurrence) ?? { at: 0 };
  return file.archives.filter((archive) => covers(archive, where));
}

/** Someone's state for an occurrence. `older` are the files that
 * `archivesFor` names, newest first. */
export function stateIn(
  file: StateFile,
  item: string,
  occurrence = "",
  person = ME,
  older: readonly StateFile[] = []
): CheckState {
  const place = placeIn(file, item, occurrence, person);
  const latest = file.latest.get(place.key);
  if (latest) return latest.state;
  for (const source of [file, ...older]) {
    // Each has its own salt, though an older file mostly has this one's.
    const code = historyCode(source, source.salt === file.salt ? place : placeIn(source, item, occurrence, person));
    if (code !== 0) return stateOfCode(code);
  }
  return "none";
}

// --- Changing --------------------------------------------------------------

function entryFor(file: StateFile, { item, occurrence, person, ...rest }: Change): Entry {
  const { id, by, state, time, count, device } = rest;
  return { id, place: placeIn(file, item, occurrence, person), by, state, time, count, device };
}

/** In the log. */
function put(file: StateFile, entry: Entry): void {
  if (file.log.has(entry.id)) return;
  if (entry.place.series) rowIn(file, entry.place.series);
  file.log.set(entry.id, entry);
  const latest = file.latest.get(entry.place.key);
  if (!latest || compare(entry, latest) > 0) file.latest.set(entry.place.key, entry);
}

function apply(file: StateFile, entry: Entry): void {
  if (file.log.has(entry.id)) return;
  if (entry.time > file.foldedUntil) put(file, entry);
  else applyLate(file, entry);
}

/** Applies changes. In any order, and again, gives the same. */
export function applyChanges(file: StateFile, changes: readonly Change[]): void {
  for (const change of changes) apply(file, entryFor(file, change));
}

/** Applies what only `from`'s log has, and returns how many that were.
 * Without `late`, only what this file could still have in its log. */
export function applyLogOf(file: StateFile, from: StateFile, late: boolean): number {
  const missing = [...from.log.values()].filter(
    ({ id, time, place }) =>
      !file.log.has(id) && (late || time > file.foldedUntil) && (place.series !== null || from.salt === file.salt)
  );
  for (const entry of missing) apply(file, { ...entry });
  return missing.length;
}

/**
 * The server's version, unless this device has seen a newer one: then its
 * own, with the changes that only the server's has. `restored` says that the
 * result has something that the server's hasn't. At least one is there.
 */
export function newestOf(stored: StateFile | undefined, mine: StateFile | undefined): { file: StateFile; restored: boolean } {
  if (!stored || !mine) return { file: (stored ?? mine)!, restored: !stored };
  if (mine.revision > stored.revision) {
    applyLogOf(mine, stored, true);
    return { file: mine, restored: true };
  }
  // Another device may have saved on top of the older version since, and
  // then the count says nothing. But a change stays in the log until it is
  // folded, so one that is in neither was lost.
  return { file: stored, restored: applyLogOf(stored, mine, false) > 0 };
}

/** The year of a moment, for `setHistory`. */
function yearOf(time: number): number | null {
  const year = new Date(time).getUTCFullYear();
  return isCount(year) ? year : null;
}

/** The history doesn't say when, so nothing tells which came last. The
 * stronger state stays: done, then dismissed, then not done. A check-off is
 * never lost this way. */
function applyLate(file: StateFile, { place, state, time }: Entry): void {
  const current = historyCode(file, place);
  // An older file may say "done", which would have to stay.
  const unknown = current === 0 && file.archives.some((archive) => coversPlace(archive, place));
  if (state === "done" || (state === "dismissed" && stateOfCode(current) !== "done" && !unknown)) {
    setHistory(file, place, CODES[state], yearOf(time));
  }
}

/** Moves the oldest changes from the log to the history: those older than
 * 30 days, and all but the newest `keep`. */
export function fold(file: StateFile, keep = MAX_LOG): void {
  foldBesides(file, keep);
}

/** `moved` is history that is about to be in an older file. */
function foldBesides(file: StateFile, keep: number, moved?: Moved): void {
  const all = [...file.log.values()].sort(compare);
  const cut = file.clock - LOG_MS;
  const older = moved ? [...file.archives, moved] : file.archives;
  all.forEach((entry, i) => {
    const { id, place, state, time } = entry;
    if (time >= cut && i >= all.length - keep) return;
    // An older file may still say "done".
    const over = state === "none" && older.some((archive) => coversPlace(archive, place));
    setHistory(file, place, over ? NOT_DONE_ANY_MORE : CODES[state], yearOf(time));
    file.foldedUntil = Math.max(file.foldedUntil, Math.min(time, file.clock));
    file.log.delete(id);
    if (file.latest.get(place.key) === entry) file.latest.delete(place.key);
  });
}

// --- One item --------------------------------------------------------------

/** What an item and a person are called in another file. */
export interface Names {
  item: string;
  person: string;
  device: (name: string) => string;
}

/** A change, as the other file holds it. The same each time, so that it
 * still counts once if it gets there twice. */
export function renamed(change: Change, { item, person, device: nameOf }: Names): Change {
  const device = nameOf(change.device);
  const known = parseId(change.id, change.device);
  const id = known ? changeId(device, known, known.tab) : nameOf(change.id);
  return { ...change, id, item, person, by: person, device };
}

/** The fingerprints that an item without a repeat, or a list with these
 * entries, can have, with what each is of. */
function printsOf(file: StateFile, item: string, entries: readonly string[]): Map<string, string> {
  const places = ["", ...entries].map((occurrence) => [placeIn(file, item, occurrence, ME), occurrence] as const);
  return new Map(places.flatMap(([{ key, series }, occurrence]) => (series ? [] : [[key, occurrence]])));
}
const isOwn = (series: Series, item: string) => series.item === item && series.person === ME;

/**
 * What someone dismissed is only for them (until #154), so it stays in their
 * private file when the item is shared. What undid it stays too, until it is
 * in the history: another device's copy may still have the dismissal, and
 * would take it for a change that was lost.
 */
function staysPrivate(file: StateFile): (place: Place) => boolean {
  const logged = new Set([...file.log.values()].filter((entry) => entry.state === "dismissed").map(({ place }) => place.key));
  return (place) => logged.has(place.key) || [CODES.dismissed, NOT_DONE_ANY_MORE].includes(historyCode(file, place));
}
/** All places of an item that has a repeat that the history of a row has. */
function* placesOf(row: Row): Generator<[Place, number]> {
  const at = (at: number): Place => ({ key: JSON.stringify([row.item, occurrenceAt(row.track, at), row.person]), series: row, at });
  for (const [year, codes] of row.years) {
    const first = dayOf(`${String(year).padStart(4, "0")}-01-01`);
    for (let day = 0; day < codes.length; day++) if (codes[day] !== 0) yield [at(first + day), codes[day]!];
  }
  for (const [time, code] of row.times) yield [at(time), code];
}
/** Whether a change to this occurrence of a shared item also belongs in the
 * private file. */
export const isPrivatePlace = (file: StateFile, item: string, occurrence: string): boolean =>
  staysPrivate(file)(placeIn(file, item, occurrence, ME));

/** When someone last changed this, if that is still in the log. */
export function lastChange(file: StateFile, item: string, occurrence: string, person: string): Stamp | null {
  return file.latest.get(placeIn(file, item, occurrence, person).key) ?? null;
}

/**
 * What private files have about one item, as a file with other names.
 * `sources` has the oldest first. `entries` are those of a list: a
 * fingerprint alone doesn't tell what it is of. Without what is dismissed.
 * `since` is until when the other file has all changes in its history. What
 * stays here as well (see staysPrivate) was taken before then.
 */
export function takeItem(
  sources: readonly StateFile[],
  item: string,
  entries: readonly string[],
  names: Names,
  salt: string,
  since = -1
): StateFile {
  const taken = emptyFile(salt);
  for (const source of sources) {
    const prints = printsOf(source, item, entries);
    const stays = staysPrivate(source);
    const isDismissed = (place: Place) =>
      (source.latest.get(place.key)?.state ?? stateOfCode(historyCode(source, place))) === "dismissed";
    const skips = (place: Place) => isDismissed(place) || (since >= 0 && stays(place));
    for (const row of source.rows.values()) {
      if (!isOwn(row, item)) continue;
      const series = seriesOf(names.item, row.track, names.person);
      for (const [place, code] of placesOf(row)) {
        if (code !== CODES.dismissed && !skips(place)) setHistory(taken, { key: "", series, at: place.at }, code, null);
      }
    }
    for (const { year, codes } of source.once) {
      for (const [print, code] of codes) {
        const occurrence = prints.get(print);
        if (occurrence === undefined || code === CODES.dismissed || skips({ key: print, series: null, at: 0 })) continue;
        setHistory(taken, placeIn(taken, names.item, occurrence, names.person), code, year);
      }
    }
    taken.clock = Math.max(taken.clock, source.clock);
    taken.foldedUntil = Math.max(taken.foldedUntil, source.foldedUntil);
    for (const { place, ...entry } of source.log.values()) {
      const { series, at, key } = place;
      const occurrence = series ? (isOwn(series, item) ? occurrenceAt(series.track, at) : undefined) : prints.get(key);
      if (occurrence === undefined || entry.state === "dismissed" || isDismissed(place)) continue;
      if (entry.time <= since && stays(place)) continue;
      put(taken, entryFor(taken, renamed({ ...entry, item, occurrence, person: ME }, names)));
    }
  }
  return taken;
}

/** Whether a private file had anything about an item that takeItem takes. It
 * no longer does. */
export function dropItem(file: StateFile, item: string, entries: readonly string[]): boolean {
  const prints = printsOf(file, item, entries);
  const isOf = ({ series, key }: Place) => (series ? isOwn(series, item) : prints.has(key));
  const logged = [...file.log.values()].map(({ place }) => place).filter(isOf);
  const history = [...file.rows.values()].filter((row) => isOwn(row, item)).flatMap((row) => [...placesOf(row)].map(([place]) => place));
  const once = [...prints.keys()].map((key): Place => ({ key, series: null, at: 0 })).filter((place) => historyCode(file, place) !== 0);
  const going = new Map([...logged, ...history, ...once].map((place) => [place.key, place]));
  const stays = staysPrivate(file);
  for (const [key, place] of going) if (stays(place)) going.delete(key);
  for (const place of going.values()) {
    setHistory(file, place, 0, null);
    file.latest.delete(place.key);
  }
  for (const [id, { place }] of file.log) if (going.has(place.key)) file.log.delete(id);
  return going.size > 0;
}

/** Adds all that `from` has, and returns whether there was anything new. Both
 * need the same salt. Where their histories differ, the stronger state stays,
 * as with a change that comes late. */
export function mergeFile(file: StateFile, from: StateFile): boolean {
  let isNew = false;
  const add = (place: Place, code: number, year: number | null) => {
    const current = historyCode(file, place);
    if (code === 0 || (current !== 0 && !(code === CODES.done || (code === CODES.dismissed && current !== CODES.done)))) return;
    if (code === current) return;
    setHistory(file, place, code, year);
    isNew = true;
  };
  for (const row of from.rows.values()) {
    for (const [year, codes] of row.years) {
      const first = dayOf(`${String(year).padStart(4, "0")}-01-01`);
      codes.forEach((code, day) => add({ key: "", series: row, at: first + day }, code, null));
    }
    for (const [at, code] of row.times) add({ key: "", series: row, at }, code, null);
  }
  for (const { year, codes } of from.once) for (const [key, code] of codes) add({ key, series: null, at: 0 }, code, year);
  file.clock = Math.max(file.clock, from.clock);
  file.foldedUntil = Math.max(file.foldedUntil, from.foldedUntil);
  for (const entry of from.log.values()) {
    isNew ||= !file.log.has(entry.id);
    apply(file, { ...entry });
  }
  return isNew;
}

// --- Making room -----------------------------------------------------------

/** History taken out of a file, to be added to an older one. */
export interface Moved {
  file: StateFile;
  years: number[];
  lists: boolean;
}

/**
 * Makes the file fit, and returns the history that no longer did, or null
 * if all of it does. The caller stores that elsewhere *before* it saves the
 * file, and adds where to `archives`.
 *
 * First the years before this one go, the oldest first, then what isn't kept
 * by day, also by year. Only then is the log shortened, because a short log
 * makes more changes "late". This year's days go last.
 */
export function makeRoom(file: StateFile, limit = MAX_FILE_BYTES, roomy = Math.min(ROOMY_BYTES, limit)): Moved | null {
  if (fileSize(file) <= limit) return null;
  const moved: Moved = { file: emptyFile(file.salt), years: [], lists: false };
  const enough = () => fileSize(file) <= roomy;
  const thisYear = new Date(file.clock).getUTCFullYear();

  const moveYears = (which: (year: number) => boolean) => {
    const years = new Set([...file.rows.values()].flatMap((row) => [...row.years.keys()]));
    for (const year of [...years].filter(which).sort((a, b) => a - b)) {
      if (enough()) return;
      moveYear(file, moved, year);
    }
  };
  moveYears((year) => year < thisYear);
  while (!enough() && moveLists(file, moved));
  for (let keep = MAX_LOG / 2; !enough() && keep >= 1; keep = Math.floor(keep / 2)) foldBesides(file, keep, moved);
  if (!enough()) foldBesides(file, 0, moved);
  while (!enough() && moveLists(file, moved));
  moveYears(() => true);

  if (fileSize(file) > limit) throw new Error("Your check-offs don't fit any more, so they weren't saved.");
  return moved.years.length > 0 || moved.lists ? moved : null;
}

function moveYear(file: StateFile, moved: Moved, year: number): void {
  for (const row of file.rows.values()) {
    const codes = row.years.get(year);
    if (!codes) continue;
    row.years.delete(year);
    rowIn(moved.file, row).years.set(year, codes);
  }
  if (!moved.years.includes(year)) moved.years.push(year);
}

/** The oldest year of what doesn't repeat, or after those the lists of
 * repeats by the hour. False when there is nothing left. */
function moveLists(file: StateFile, moved: Moved): boolean {
  const group = file.once.find(({ codes }) => codes.size > 0);
  const listed = group ? [] : [...file.rows.values()].filter((row) => row.times.size > 0);
  if (group) {
    for (const [print, code] of group.codes) groupIn(moved.file, group.year).codes.set(print, code);
    group.codes.clear();
  }
  for (const row of listed) {
    const into = rowIn(moved.file, row);
    for (const [at, code] of row.times) into.times.set(at, code);
    row.times.clear();
  }
  const some = group !== undefined || listed.length > 0;
  moved.lists ||= some;
  return some;
}

/** Adds moved history to an older file. What was moved is newer. False, and
 * nothing is added, if its fingerprints can't be compared. */
export function addHistory(older: StateFile, moved: Moved): boolean {
  if (older.salt !== moved.file.salt) return false;
  for (const from of moved.file.rows.values()) {
    const row = rowIn(older, from);
    for (const [year, codes] of from.years) {
      const into = yearIn(row, year);
      codes.forEach((code, day) => code !== 0 && (into[day] = code));
    }
    for (const [at, code] of from.times) setHistory(older, { key: "", series: row, at }, code, null);
  }
  for (const { year, codes } of moved.file.once) {
    for (const [key, code] of codes) setHistory(older, { key, series: null, at: 0 }, code, year);
  }
  return true;
}
