/** The first format of the check-off file, as it was on main until #253, to
 * make old files with and to compare the answers of today's with. */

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
 * be used is skipped, and kept when the file is saved.
 */

export type CheckState = "none" | "done" | "dismissed";

/** Whose file it is, in a private file. Not written out, to save room. */
export const ME = "me";

export interface Change {
  /** Unique, so that a change applied twice counts once. One that starts
   * with its device and a dot takes less room. */
  id: string;
  item: string;
  /** Which occurrence. "" for an item without a repeat. An occurrence on a
   * day is `dayKey(...)`, which takes the least room. Anything else is kept
   * in a list. */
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

/** Days of one year in 2 bits each, for one person and time of day. */
interface Track {
  raw: Fields;
  person: string;
  name: string;
  years: Map<number, Uint8Array>;
}
interface ListItem {
  raw: Fields;
  person: string;
  occurrence: string;
  code: number;
}
interface LogEntry {
  raw: Fields;
  change: Change;
}
interface Section {
  raw: Fields;
  item: string;
  tracks: Track[];
  list: ListItem[];
  log: LogEntry[];
  /** What couldn't be read, by field. */
  odd: { tracks: unknown[]; list: unknown[]; log: unknown[] };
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
  sections: Map<string, Section>;
  archives: Archive[];
  odd: { sections: unknown[]; archives: unknown[] };
}

const FORMAT = 1;
/** How long changes stay in the log, with the time they were made. */
export const LOG_MS = 30 * 24 * 3_600_000;
export const MAX_LOG = 1000;
/** Most occurrences of one item that are kept in a list, for each person. The
 * oldest go: of a repeat by the hour, last month says little. */
export const MAX_LISTED = 200;
/** Most bytes of JSON: an item holds 128 KB of base64, encryption included. */
export const MAX_FILE_BYTES = 96 * 1024 - 64;
/** Old history moves on until the file is this small, so that it doesn't
 * have to with every save. */
const ROOMY_BYTES = 64 * 1024;

/** The file was written by a version with another format. Saving it from
 * here could lose what that version put in it. */
export class NewerFileError extends Error {
  constructor() {
    super("Your check-offs were saved by a newer version of the app. Reload the page to update it.");
    this.name = "NewerFileError";
  }
}

// --- Reading and writing ---------------------------------------------------

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 200;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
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
/** A person, who is left out when it is the file's owner. */
const readPerson = (value: unknown): string | null => (value === undefined ? ME : isText(value) ? value : null);
const writePerson = (person: string) => (person === ME ? undefined : person);

/** 2 bits. 3 is "not done, whatever the older file says", and otherwise the
 * same as 0. */
const CODES: Record<CheckState, number> = { none: 0, done: 1, dismissed: 2 };
const NOT_DONE_ANY_MORE = 3;
const stateOfCode = (code: number): CheckState => (code === 1 ? "done" : code === 2 ? "dismissed" : "none");
const isCode = (value: unknown): value is number => value === 1 || value === 2 || value === 3;

const YEAR_BYTES = 92;
function readBits(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || value.length > 128) return null;
  try {
    const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    if (bytes.length > YEAR_BYTES) return null;
    const year = new Uint8Array(YEAR_BYTES);
    year.set(bytes);
    return year;
  } catch {
    return null;
  }
}
/** Without the empty end, or undefined when nothing is left. */
function writeBits(bits: Uint8Array): string | undefined {
  let end = bits.length;
  while (end > 0 && bits[end - 1] === 0) end--;
  return end === 0 ? undefined : btoa(String.fromCharCode(...bits.subarray(0, end)));
}

function readTrack(raw: Fields): Track | null {
  const person = readPerson(raw.p);
  if (person === null || !isText(raw.t) || !isObject(raw.y)) return null;
  const years = new Map<number, Uint8Array>();
  for (const [year, value] of Object.entries(raw.y)) {
    const bits = /^\d{4}$/.test(year) ? readBits(value) : null;
    if (bits) years.set(Number(year), bits);
  }
  return { raw, person, name: raw.t, years };
}
function writeTrack({ raw, person, name, years }: Track): Fields | null {
  // Years that couldn't be read stay as they are.
  const y: Fields = {};
  for (const [year, value] of Object.entries(raw.y ?? {})) {
    if (!/^\d{4}$/.test(year) || !readBits(value)) y[year] = value;
  }
  for (const [year, bits] of years) {
    const value = writeBits(bits);
    if (value) y[year] = value;
  }
  return Object.keys(y).length > 0 ? { ...raw, p: writePerson(person), t: name, y } : null;
}

function readListItem(raw: Fields): ListItem | null {
  const person = readPerson(raw.p);
  const occurrence = raw.o ?? "";
  if (person === null || !(occurrence === "" || isText(occurrence)) || !isCode(raw.s)) return null;
  return { raw, person, occurrence, code: raw.s };
}

function readLogEntry(item: string, raw: Fields): LogEntry | null {
  const person = readPerson(raw.p);
  const by = readPerson(raw.b);
  const occurrence = raw.o ?? "";
  const count = raw.n ?? 0;
  const state = raw.s === 0 || raw.s === 1 || raw.s === 2 ? stateOfCode(raw.s) : null;
  if (person === null || by === null || state === null || !(occurrence === "" || isText(occurrence))) return null;
  if (!isText(raw.i) || !isCount(raw.t) || !isCount(count)) return null;
  const device = raw.d ?? raw.i.split(".")[0];
  if (!isText(device)) return null;
  return { raw, change: { id: raw.i, item, occurrence, person, by, state, time: raw.t, count, device } };
}
function writeLogEntry({ raw, change }: LogEntry): Fields {
  return {
    ...raw,
    i: change.id,
    p: writePerson(change.person),
    b: writePerson(change.by),
    o: change.occurrence || undefined,
    s: CODES[change.state],
    t: change.time,
    n: change.count || undefined,
    d: change.id.startsWith(`${change.device}.`) ? undefined : change.device,
  };
}

/** A change as it was kept on a device, or null when it can't be used. */
export function readChange(raw: unknown): Change | null {
  if (!isObject(raw)) return null;
  const { id, item, occurrence, person, by, state, time, count, device } = raw;
  if (![id, item, person, by, device].every(isText) || !(occurrence === "" || isText(occurrence))) return null;
  if (!(state === "none" || state === "done" || state === "dismissed") || !isCount(time) || !isCount(count)) return null;
  return { id, item, occurrence, person, by, state, time, count, device } as Change;
}

function readSection(raw: Fields): Section | null {
  const { item } = raw;
  if (!isText(item)) return null;
  const [tracks, oddTracks] = sort(raw.tracks, readTrack);
  const [list, oddList] = sort(raw.list, readListItem);
  const [log, oddLog] = sort(raw.log, (entry) => readLogEntry(item, entry));
  return { raw, item, tracks, list, log, odd: { tracks: oddTracks, list: oddList, log: oddLog } };
}
const orNothing = (items: unknown[]) => (items.length > 0 ? items : undefined);
function writeSection({ raw, item, tracks, list, log, odd }: Section): Fields {
  return {
    ...raw,
    item,
    tracks: orNothing([...tracks.map(writeTrack).filter((track) => track !== null), ...odd.tracks]),
    list: orNothing([
      ...list.map((l) => ({ ...l.raw, p: writePerson(l.person), o: l.occurrence || undefined, s: l.code })),
      ...odd.list,
    ]),
    log: orNothing([...log.map(writeLogEntry), ...odd.log]),
  };
}

function readArchive(raw: Fields): Archive | null {
  const { eventId, viewToken, editToken, eventKey, years, lists } = raw;
  if (![eventId, viewToken, editToken, eventKey].every(isText) || !Array.isArray(years) || !years.every(isCount)) return null;
  return { ...raw, eventId, viewToken, editToken, eventKey, years, lists: lists === true } as Archive;
}

export function emptyFile(): StateFile {
  return {
    raw: {},
    revision: 0,
    clock: 0,
    foldedUntil: -1,
    sections: new Map(),
    archives: [],
    odd: { sections: [], archives: [] },
  };
}

/**
 * The file as it was decrypted. `savedAt` is when the server stored this
 * version. A change in it can't have been made later than that, so a time
 * that is later came from a wrong clock, and becomes that moment. Every
 * device that reads this version does the same, and a change made after
 * seeing it always wins.
 */
export function readFile(contents: unknown, savedAt: number): StateFile {
  const file = emptyFile();
  if (!isObject(contents)) return file;
  if (typeof contents.v === "number" && contents.v > FORMAT) throw new NewerFileError();
  file.raw = contents;
  file.revision = isCount(contents.revision) ? contents.revision : 0;
  // Never back, in case the server's own clock is wrong for a while.
  file.clock = Math.max(isCount(contents.clock) ? contents.clock : 0, savedAt);
  [file.archives, file.odd.archives] = sort(contents.archives, readArchive);
  file.foldedUntil = isCount(contents.foldedUntil) ? contents.foldedUntil : -1;
  [, file.odd.sections] = sort(contents.sections, (raw) => {
    const section = readSection(raw);
    // A second one for the same item isn't used, but it is kept.
    if (!section || file.sections.has(section.item)) return null;
    file.sections.set(section.item, section);
    return section;
  });
  capTimes(file);
  return file;
}

function capTimes(file: StateFile): void {
  const { clock } = file;
  const early: LogEntry[] = [];
  let count = -1;
  file.foldedUntil = Math.min(file.foldedUntil, clock);
  for (const section of file.sections.values()) {
    for (const entry of section.log) {
      if (entry.change.time > clock) early.push(entry);
      else if (entry.change.time === clock) count = Math.max(count, entry.change.count);
    }
  }
  // They keep their order among each other.
  early.sort((a, b) => compare(a.change, b.change));
  for (const entry of early) entry.change = { ...entry.change, time: clock, count: ++count };
}

/** What to encrypt. */
export function writeFile(file: StateFile): Fields {
  return {
    ...file.raw,
    v: FORMAT,
    revision: file.revision,
    clock: file.clock,
    foldedUntil: file.foldedUntil < 0 ? undefined : file.foldedUntil,
    archives: orNothing([...file.archives, ...file.odd.archives]),
    sections: [...[...file.sections.values()].map(writeSection), ...file.odd.sections],
  };
}

export function fileSize(file: StateFile): number {
  return new TextEncoder().encode(JSON.stringify(writeFile(file))).length;
}

// --- Days ------------------------------------------------------------------

/**
 * The occurrence on a local day, `YYYY-MM-DD`. `track` tells apart what can
 * happen more than once a day, such as "09:00". Its place in the file follows
 * from the date alone, so nothing has to walk the series from its start.
 */
export function dayKey(date: string, track: string): string {
  return `${date}@${track}`;
}

function parseDay(occurrence: string): { year: number; day: number; track: string } | null {
  const match = /^(\d{4})-(\d\d)-(\d\d)@(.+)$/s.exec(occurrence);
  if (!match) return null;
  const date = new Date(`${occurrence.slice(0, 10)}T00:00:00Z`);
  // "2027-02-30" is another day, or none.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== occurrence.slice(0, 10)) return null;
  const start = new Date(`${match[1]}-01-01T00:00:00Z`);
  return { year: Number(match[1]), day: (date.getTime() - start.getTime()) / 86_400_000, track: match[4]! };
}

// --- State -----------------------------------------------------------------

/** Later changes come after earlier ones, the same way on every device. */
function compare(a: Change, b: Change): number {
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
  for (const { log } of file.sections.values()) {
    for (const { change } of log) see(change);
  }
  waiting.forEach(see);
  return now > last.time ? { time: now, count: 0 } : { time: last.time, count: last.count + 1 };
}

function historyCode(section: Section | undefined, person: string, occurrence: string): number {
  const day = parseDay(occurrence);
  if (!day) return section?.list.find((l) => l.person === person && l.occurrence === occurrence)?.code ?? 0;
  const bits = section?.tracks.find((t) => t.person === person && t.name === day.track)?.years.get(day.year);
  return bits ? (bits[day.day >> 2]! >> ((day.day & 3) * 2)) & 3 : 0;
}

function setHistory(section: Section, person: string, occurrence: string, code: number): void {
  const day = parseDay(occurrence);
  if (!day) {
    const old = section.list.find((l) => l.person === person && l.occurrence === occurrence);
    // The newest is last, so that the oldest can move on first.
    section.list = section.list.filter((l) => l !== old);
    if (code !== 0) section.list.push({ raw: old?.raw ?? {}, person, occurrence, code });
    const listed = section.list.filter((l) => l.person === person);
    if (listed.length > MAX_LISTED) section.list.splice(section.list.indexOf(listed[0]!), 1);
    return;
  }
  let track = section.tracks.find((t) => t.person === person && t.name === day.track);
  if (!track) section.tracks.push((track = { raw: {}, person, name: day.track, years: new Map() }));
  const bits = track.years.get(day.year) ?? new Uint8Array(YEAR_BYTES);
  const shift = (day.day & 3) * 2;
  bits[day.day >> 2] = (bits[day.day >> 2]! & ~(3 << shift)) | (code << shift);
  track.years.set(day.year, bits);
}

function covers({ years, lists }: Pick<Archive, "years" | "lists">, occurrence: string): boolean {
  const day = parseDay(occurrence);
  return day ? years.includes(day.year) : lists;
}

/** The older files that may have something about this occurrence. */
export function archivesFor(file: StateFile, occurrence: string): Archive[] {
  return file.archives.filter((archive) => covers(archive, occurrence));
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
  const section = file.sections.get(item);
  let latest: Change | undefined;
  for (const { change } of section?.log ?? []) {
    if (change.person !== person || change.occurrence !== occurrence) continue;
    if (!latest || compare(change, latest) > 0) latest = change;
  }
  if (latest) return latest.state;
  for (const source of [section, ...older.map((f) => f.sections.get(item))]) {
    const code = historyCode(source, person, occurrence);
    if (code !== 0) return stateOfCode(code);
  }
  return "none";
}

// --- Changing --------------------------------------------------------------

/** Applies changes. In any order, and again, gives the same. */
export function applyChanges(file: StateFile, changes: readonly Change[]): void {
  for (const change of changes) {
    const section = sectionIn(file, change.item);
    if (section.log.some((entry) => entry.change.id === change.id)) continue;
    if (change.time > file.foldedUntil) section.log.push({ raw: {}, change });
    else applyLate(file, section, change);
  }
}

/** The history doesn't say when, so nothing tells which came last. The
 * stronger state stays: done, then dismissed, then not done. A check-off is
 * never lost this way. */
function applyLate(file: StateFile, section: Section, { person, occurrence, state }: Change): void {
  const current = historyCode(section, person, occurrence);
  // An older file may say "done", which would have to stay.
  const unknown = current === 0 && archivesFor(file, occurrence).length > 0;
  if (state === "done" || (state === "dismissed" && stateOfCode(current) !== "done" && !unknown)) {
    setHistory(section, person, occurrence, CODES[state]);
  }
}

/** Moves the oldest changes from the log to the history: those older than
 * 30 days, and all but the newest `keep`. */
export function fold(file: StateFile, keep = MAX_LOG): void {
  foldBesides(file, keep);
}

/** `moved` is history that is about to be in an older file. */
function foldBesides(file: StateFile, keep: number, moved?: Moved): void {
  const all = [...file.sections.values()].flatMap((section) => section.log.map((entry) => ({ section, entry })));
  all.sort((a, b) => compare(a.entry.change, b.entry.change));
  const cut = file.clock - LOG_MS;
  const folded = new Set<LogEntry>();
  all.forEach(({ section, entry }, i) => {
    const { person, occurrence, state, time } = entry.change;
    if (time >= cut && i >= all.length - keep) return;
    // An older file may still say "done".
    const over =
      state === "none" && (archivesFor(file, occurrence).length > 0 || (moved !== undefined && covers(moved, occurrence)));
    setHistory(section, person, occurrence, over ? NOT_DONE_ANY_MORE : CODES[state]);
    file.foldedUntil = Math.max(file.foldedUntil, Math.min(time, file.clock));
    folded.add(entry);
  });
  if (folded.size === 0) return;
  for (const section of file.sections.values()) section.log = section.log.filter((entry) => !folded.has(entry));
  dropEmpty(file);
}

/** Without this, every item that was ever checked off would take room. */
function dropEmpty(file: StateFile): void {
  const known = ["item", "tracks", "list", "log"];
  for (const section of file.sections.values()) {
    const { raw, item, tracks, list, log, odd } = section;
    section.tracks = tracks.filter((track) => writeTrack(track) !== null);
    if ([section.tracks, list, log, ...Object.values(odd)].some((part) => part.length > 0)) continue;
    if (Object.keys(raw).some((field) => !known.includes(field))) continue;
    file.sections.delete(item);
  }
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
 * First the years before this one go, the oldest first, then the oldest
 * items that aren't kept by day. Only then is the log shortened, because a
 * short log makes more changes "late". This year goes last.
 */
export function makeRoom(file: StateFile, limit = MAX_FILE_BYTES, roomy = Math.min(ROOMY_BYTES, limit)): Moved | null {
  if (fileSize(file) <= limit) return null;
  const moved: Moved = { file: emptyFile(), years: [], lists: false };
  const enough = () => {
    dropEmpty(file);
    return fileSize(file) <= roomy;
  };
  const thisYear = new Date(file.clock).getUTCFullYear();

  const moveYears = (which: (year: number) => boolean) => {
    const years = new Set([...file.sections.values()].flatMap((s) => s.tracks.flatMap((t) => [...t.years.keys()])));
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
  dropEmpty(file);

  if (fileSize(file) > limit) throw new Error("Your check-offs don't fit any more, so they weren't saved.");
  return moved.years.length > 0 || moved.lists ? moved : null;
}

function sectionIn(file: StateFile, item: string): Section {
  let section = file.sections.get(item);
  if (!section) {
    const odd = { tracks: [], list: [], log: [] };
    section = { raw: {}, item, tracks: [], list: [], log: [], odd };
    file.sections.set(item, section);
  }
  return section;
}

function moveYear(file: StateFile, moved: Moved, year: number): void {
  for (const section of file.sections.values()) {
    for (const track of section.tracks) {
      const bits = track.years.get(year);
      if (!bits) continue;
      track.years.delete(year);
      const { person, name } = track;
      sectionIn(moved.file, section.item).tracks.push({ raw: {}, person, name, years: new Map([[year, bits]]) });
    }
  }
  if (!moved.years.includes(year)) moved.years.push(year);
}

/** The older half of the lists. False when there are none. */
function moveLists(file: StateFile, moved: Moved): boolean {
  const sections = [...file.sections.values()].filter((s) => s.list.length > 0);
  for (const section of sections.slice(0, Math.ceil(sections.length / 2))) {
    sectionIn(moved.file, section.item).list.push(...section.list);
    section.list = [];
  }
  moved.lists ||= sections.length > 0;
  return sections.length > 0;
}

/** Adds moved history to an older file. What was moved is newer. */
export function addHistory(older: StateFile, moved: Moved): void {
  for (const { item, tracks, list } of moved.file.sections.values()) {
    const section = sectionIn(older, item);
    for (const { person, occurrence, code } of list) setHistory(section, person, occurrence, code);
    for (const { person, name, years } of tracks) {
      for (const [year, bits] of years) {
        for (let day = 0; day < YEAR_BYTES * 4; day++) {
          const code = (bits[day >> 2]! >> ((day & 3) * 2)) & 3;
          if (code === 0) continue;
          const date = new Date(Date.UTC(year, 0, 1 + day)).toISOString().slice(0, 10);
          // Bits after the last day of the year mean nothing.
          if (!date.startsWith(`${year}-`)) continue;
          setHistory(section, person, dayKey(date, name), code);
        }
      }
    }
  }
}
