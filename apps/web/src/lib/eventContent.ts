import {
  CheckoffFileSchema,
  HistoryEraSchema,
  MAX_SHARED_TAGS,
  START_FIELDS,
  type CheckoffFile,
  type EventContent,
  type HistoryEra,
  type ListEntry,
  type OccurrenceOverride,
} from "@schedule-app/shared";
import { isDeadline } from "./deadline.js";
import { readableRule } from "./recurrence.js";
import { isTagName } from "./tags.js";

/**
 * Reading decrypted event content. Whoever can edit an event decides what
 * is in it, and older and newer versions of the app write it too, so its
 * shape is checked here, once, before anything else uses it.
 *
 * Reading is lenient on purpose. An event is never hidden for breaking a
 * limit that only applies when saving, such as a long title. A field that
 * can't be used is left out of what is shown, but its stored value is
 * remembered, and saving puts it back unless the person changed that field.
 */

/** Stored values of the fields that couldn't be used. A symbol, so it can't
 * clash with a stored field and is never saved itself. */
const STORED = Symbol("stored");
type WithStored = { [STORED]?: Record<string, unknown> };

/** Furthest a time may be from 1970 (over 120,000 years), so that adding a
 * duration to one always gives a valid date. */
const MAX_TIME_MS = 4e15;

function isTime(value: unknown): value is string {
  return typeof value === "string" && Math.abs(new Date(value).getTime()) <= MAX_TIME_MS;
}

function isAfter(end: string, start: string): boolean {
  return new Date(end).getTime() > new Date(start).getTime();
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Longest rank that is used. New ranks grow by about one character for
 * every six events, and are built on the highest one there is. */
const MAX_RANK_LENGTH = 2000;

/** Whether fractionalRank can compute with it. */
function isRank(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_RANK_LENGTH && /^[0-9A-Za-z]*[1-9A-Za-z]$/.test(value);
}

function isOverride(value: unknown): value is OccurrenceOverride {
  return (
    isObject(value) &&
    isTime(value.occurrence) &&
    isTime(value.startTime) &&
    (value.endTime === undefined || (isTime(value.endTime) && isAfter(value.endTime, value.startTime)))
  );
}

const isCheckoffFile = (value: unknown): value is CheckoffFile => CheckoffFileSchema.safeParse(value).success;
const isEra = (value: unknown): value is HistoryEra => HistoryEraSchema.safeParse(value).success;

/** The items of a list that can be used. The same list when all can. */
function usable<T>(value: unknown, check: (item: unknown) => item is T): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter(check);
  return items.length === value.length ? value : items;
}

/** The entries of a list that can be used. Of two with one id, the first. */
function usableEntries(value: unknown): ListEntry[] | undefined {
  const ids = new Set<string>();
  return usable(value, (entry): entry is ListEntry => {
    if (!isObject(entry) || !isString(entry.id) || !/^.{1,64}$/s.test(entry.id) || !isString(entry.text)) return false;
    if (ids.has(entry.id)) return false;
    ids.add(entry.id);
    return true;
  });
}

/** Shared tags that can be used. */
function usableTags(value: unknown): string[] | undefined {
  const tags = usable(value, isTagName);
  if (!tags || tags.length === 0) return undefined;
  return tags.length > MAX_SHARED_TAGS ? tags.slice(0, MAX_SHARED_TAGS) : tags;
}

const optional = <T>(value: unknown, check: (v: unknown) => v is T) => (check(value) ? value : undefined);
const isString = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

/** Whether an item has a start. One without is a goal: it isn't on the
 * timeline and doesn't occur on any day. */
export function hasStart<T extends { startTime?: string }>(item: T): item is T & { startTime: string } {
  return item.startTime !== undefined;
}

/** Content that can be shown, or null when it can't be: it isn't an event,
 * or its start can't be used. A start that is there but broken doesn't make
 * it a goal, which would hide that something is wrong. */
export function readEventContent(raw: unknown): EventContent | null {
  if (!isObject(raw)) return null;
  const { startTime } = raw;
  if (startTime === undefined ? !isString(raw.title) : !isTime(startTime)) return null;
  const start = startTime as string | undefined;
  const recurrence = start ? readableRule(raw.recurrence, new Date(start)) : undefined;
  const readable: EventContent = {
    // Untitled events are shown as such.
    title: isString(raw.title) ? raw.title : "",
    startTime: start,
    description: optional(raw.description, isString),
    location: optional(raw.location, isString),
    endTime: start && isTime(raw.endTime) && isAfter(raw.endTime, start) ? raw.endTime : undefined,
    continuous: start ? optional(raw.continuous, isBoolean) : undefined,
    important: optional(raw.important, isBoolean),
    rank: optional(raw.rank, isRank),
    // Something that repeats has none in this version.
    deadline: recurrence ? undefined : optional(raw.deadline, isDeadline),
    tags: usableTags(raw.tags),
    entries: usableEntries(raw.entries),
    recurrence,
    skippedOccurrences: start ? usable(raw.skippedOccurrences, isTime) : undefined,
    occurrenceOverrides: start ? usable(raw.occurrenceOverrides, isOverride) : undefined,
    history: start ? usable(raw.history, isEra) : undefined,
    checkoffFile: optional(raw.checkoffFile, isCheckoffFile),
  };

  // Unknown fields stay, and so do usable ones exactly as stored.
  const content: Record<string, unknown> = { ...raw };
  const stored: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(readable)) {
    if (value === raw[field]) continue;
    if (field in raw) stored[field] = raw[field];
    if (value === undefined) delete content[field];
    else content[field] = value;
  }
  if (Object.keys(stored).length > 0) (content as WithStored)[STORED] = stored;
  return content as unknown as EventContent;
}

/** A title to recognise content by that can't be shown otherwise. */
export function titleOf(raw: unknown): string | undefined {
  return isObject(raw) && isString(raw.title) && raw.title.trim() ? raw.title : undefined;
}

/** `content` as it is stored: with `changes`, and with the stored value of
 * every field that couldn't be used and hasn't been changed. What belongs to
 * a start isn't put back when the start was added or removed, nor a deadline
 * when the repeat was: it could come to life without anyone having seen it. */
export function storedContent(content: EventContent, changes: Partial<EventContent> = {}): EventContent {
  const { [STORED]: stored = {}, ...shown } = content as EventContent & WithStored;
  const next: Record<string, unknown> = { ...shown, ...changes };
  const otherStart = hasStart(content) !== (next.startTime !== undefined);
  for (const [field, value] of Object.entries(stored)) {
    if (field === "deadline" && (content.recurrence === undefined) !== (next.recurrence === undefined)) continue;
    if (otherStart && (START_FIELDS as readonly string[]).includes(field)) continue;
    const before = (shown as Record<string, unknown>)[field];
    if (JSON.stringify(next[field]) === JSON.stringify(before)) next[field] = value;
  }
  return next as unknown as EventContent;
}
