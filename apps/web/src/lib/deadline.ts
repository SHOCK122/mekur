import { DeadlineSchema, DueAfterSchema, MAX_DUE_DAYS, type DueAfter, type RecurrenceRule, type EventContent } from "@schedule-app/shared";
import type {} from "./temporal.js";
import { hasStart } from "./eventContent.js";
import type { DecryptedEvent, ScheduledEvent } from "./events.js";

/**
 * Deadlines. One is stored as an instant, or without a time as a date: due
 * by the end of that day, wherever the person looking at it is.
 */

const isDay = (deadline: string) => !deadline.includes("T");
const here = () => Temporal.Now.timeZoneId();

/** Whether a stored value can be used. */
export function isDeadline(value: unknown): value is string {
  return DeadlineSchema.safeParse(value).success;
}

export function isDueAfter(value: unknown): value is DueAfter {
  return DueAfterSchema.safeParse(value).success;
}

const MINUTE_MS = 60_000;

/**
 * The deadline of an occurrence that starts at `start`, as an item that
 * doesn't repeat would have it. It goes along when the occurrence is moved.
 *
 * Days and times are those of the series' time zone, so that 17:00 stays 17:00
 * when clocks change. Never before the start: an occurrence can be moved to
 * after its time.
 */
export function deadlineAfter(after: DueAfter, start: Date, timeZone = here()): string {
  if ("minutes" in after) return new Date(start.getTime() + after.minutes * MINUTE_MS).toISOString();
  const day = Temporal.Instant.fromEpochMilliseconds(start.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .add({ days: after.days });
  if (after.time === undefined) return day.toString();
  const due = day.toZonedDateTime({ timeZone, plainTime: after.time }).epochMilliseconds;
  return new Date(Math.max(due, start.getTime())).toISOString();
}

/** When an item is due or, if it repeats, its occurrence that starts at
 * `start`. */
export function deadlineOf(
  item: Pick<EventContent, "deadline" | "dueAfter" | "recurrence">,
  start?: Date
): string | undefined {
  if (!item.recurrence) return item.deadline;
  return item.dueAfter && start && deadlineAfter(item.dueAfter, start, item.recurrence.tzid);
}

/** Where a deadline is on the timeline. One without a time is a minute
 * before its day ends, so that it is still in that day. */
export function dueAt(deadline: string, timeZone = here()): Date {
  if (!isDay(deadline)) return new Date(deadline);
  // The next day's start, not 24 hours on: clocks may change, even at
  // midnight.
  const nextDay = Temporal.PlainDate.from(deadline).add({ days: 1 }).toZonedDateTime({ timeZone });
  return new Date(nextDay.epochMilliseconds - MINUTE_MS);
}

/** The deadline in few words, such as "by Thu 14 Jan". */
export function deadlineText(deadline: string, locale?: string): string {
  const day = isDay(deadline);
  // Noon exists on every day, so a date is never shown as the day before.
  const at = new Date(day ? `${deadline}T12:00` : deadline);
  const text = at.toLocaleString(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
    ...(day ? {} : { hour: "numeric", minute: "2-digit" }),
  });
  return `by ${text}`;
}

/** How near a deadline is, in steps. Each one stands out more, and comes
 * before the last in the list (taskOrder.ts). */
export const nearSteps = ["later", "week", "tomorrow", "today", "overdue"] as const;
export type Near = (typeof nearSteps)[number];

/** Whether it is due by tomorrow, or overdue. That belongs with what is on
 * today. */
export const isSoon = (near: Near | undefined): boolean =>
  near !== undefined && nearSteps.indexOf(near) >= nearSteps.indexOf("tomorrow");

/** `today` is the start of the day that `now` is in. */
export function howNear(deadline: string, today: Date, now: Date): Near {
  const due = new Date(isDay(deadline) ? `${deadline}T00:00` : deadline);
  // Rounded, as clocks may change.
  const days = Math.round((new Date(due).setHours(0, 0, 0, 0) - today.getTime()) / 86_400_000);
  if (days < 0 || (!isDay(deadline) && due <= now)) return "overdue";
  return days === 0 ? "today" : days === 1 ? "tomorrow" : days < 7 ? "week" : "later";
}

/** For putting deadlines in order. Much quicker than dueAt, which a list of
 * thousands would notice. */
export const dueOrder = (deadline: string): number => new Date(isDay(deadline) ? `${deadline}T23:59:59` : deadline).getTime();

/** Whether a deadline is a time in the day from `start` to `end`. */
export const isTimeIn = (deadline: string, { start, end }: { start: Date; end: Date }): boolean =>
  !isDay(deadline) && new Date(deadline) >= start && new Date(deadline) < end;

/** As above, and said the way people do when it is near: "by tomorrow". */
export function nearText(deadline: string, near: Near, locale?: string): string {
  const text = deadlineText(deadline, locale);
  if (near === "overdue") return `Overdue: ${text.slice("by ".length)}`;
  if (near !== "today" && near !== "tomorrow") return text;
  const time = isDay(deadline) ? "" : `, ${new Date(deadline).toLocaleTimeString(locale, { timeStyle: "short" })}`;
  return `by ${near}${time}`;
}

/** What is in a form's two fields. */
export interface DeadlineInput {
  date: string;
  /** Empty for the end of the day. */
  time: string;
}

export const NO_DEADLINE: DeadlineInput = { date: "", time: "" };

export function deadlineToInput(deadline: string | undefined): DeadlineInput {
  if (deadline === undefined) return NO_DEADLINE;
  if (isDay(deadline)) return { date: deadline, time: "" };
  const local = Temporal.Instant.from(deadline).toZonedDateTimeISO(here());
  return { date: local.toPlainDate().toString(), time: local.toPlainTime().toString({ smallestUnit: "minute" }) };
}

/** The deadline to save, or undefined when there is none. */
export function deadlineFromInput({ date, time }: DeadlineInput): string | undefined {
  if (!date) return undefined;
  return time ? new Date(`${date}T${time}`).toISOString() : date;
}

/** What is in the fields for the deadline of something that repeats. Empty
 * for none. */
export interface DueAfterInput {
  unit: "days" | "minutes";
  count: string;
  time: string;
}

export const dueUnits = {
  days: { label: "Due, in days after it starts", max: MAX_DUE_DAYS },
  minutes: { label: "Due, in minutes after it starts", max: MAX_DUE_DAYS * 24 * 60 },
};

const unitOf = ({ freq }: RecurrenceRule): DueAfterInput["unit"] => (freq === "HOURLY" || freq === "MINUTELY" ? "minutes" : "days");

/** What the fields hold for `after`. It is none when it was made for another
 * kind of repeat: 2 days aren't 2 minutes. */
export function dueAfterToInput(after: DueAfter | undefined, rule: RecurrenceRule): DueAfterInput {
  const unit = unitOf(rule);
  if (after && "days" in after && unit === "days") return { unit, count: String(after.days), time: after.time ?? "" };
  if (after && "minutes" in after && unit === "minutes") return { unit, count: String(after.minutes), time: "" };
  return { unit, count: "", time: "" };
}

/** What to save, undefined for none, or what is wrong, in words. */
export function dueAfterFromInput({ unit, count, time }: DueAfterInput): DueAfter | undefined | string {
  if (!count.trim()) return undefined;
  const after = unit === "days" ? { days: Number(count), ...(time ? { time } : {}) } : { minutes: Number(count) };
  if (isDueAfter(after)) return after;
  return `The deadline must be a whole number from ${unit === "days" ? 0 : 1} to ${dueUnits[unit].max} ${unit} after the start.`;
}

/** The same deadline once the item repeats, if it isn't before the start. */
export function dueAfterFrom(deadline: string, start: Date, rule: RecurrenceRule): DueAfter | undefined {
  const timeZone = rule.tzid ?? here();
  const zoned = (at: Date) => Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
  let after: DueAfter;
  if (unitOf(rule) === "minutes") {
    after = { minutes: Math.round((dueAt(deadline).getTime() - start.getTime()) / MINUTE_MS) };
  } else {
    const due = isDay(deadline) ? null : zoned(new Date(deadline));
    const day = due?.toPlainDate() ?? Temporal.PlainDate.from(deadline);
    after = {
      days: zoned(start).toPlainDate().until(day, { largestUnit: "day" }).days,
      ...(due && { time: due.toPlainTime().toString({ smallestUnit: "minute" }) }),
    };
  }
  return isDueAfter(after) ? after : undefined;
}

/** In few words, such as "2 days after, by 17:00". */
export function dueAfterText(after: DueAfter, locale?: string): string {
  if ("minutes" in after) return `${after.minutes} ${after.minutes === 1 ? "minute" : "minutes"} after`;
  const by = after.time && `by ${new Date(`2027-01-04T${after.time}`).toLocaleTimeString(locale, { timeStyle: "short" })}`;
  const days = after.days === 0 ? "the same day" : `${after.days} ${after.days === 1 ? "day" : "days"} after`;
  return by ? `${days}, ${by}` : days;
}

/** A real example: "Mon 4 Jan, due Wed 6 Jan". */
export function dueExample(start: Date, deadline: string, locale?: string): string {
  const day = start.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" });
  return `${day}, due ${deadlineText(deadline, locale).slice("by ".length)}`;
}

/** Something as the timeline draws it. With `due` it has no start of its
 * own: `startTime` is then where its deadline is. */
export type TimelineItem = ScheduledEvent & {
  /** Whether the deadline is a day or a time. */
  due?: "day" | "time";
};

/** What is on the timeline: everything with a start, at its start, and
 * whatever has only a deadline, there. */
export function timelineItems(events: DecryptedEvent[]): TimelineItem[] {
  return events.flatMap((event): TimelineItem[] => {
    if (hasStart(event)) return [event];
    if (event.deadline === undefined) return [];
    return [
      { ...event, startTime: dueAt(event.deadline).toISOString(), due: isDay(event.deadline) ? "day" : "time" },
    ];
  });
}

/** A change made on the timeline, as it has to be saved. A move to where no
 * deadline can be stored, such as past the year 9999, leaves it as it was. */
export function changesToSave(item: TimelineItem, changes: Partial<EventContent>): Partial<EventContent> {
  if (!item.due || changes.startTime === undefined) return changes;
  const { startTime, ...rest } = changes;
  const deadline =
    item.due === "time"
      ? startTime
      : Temporal.Instant.from(startTime).toZonedDateTimeISO(here()).toPlainDate().toString();
  return isDeadline(deadline) ? { ...rest, deadline } : rest;
}

/** Where a deadline without a time goes when it is moved to `startTime`: to
 * the nearest end of a day. */
export function nearestDueDay(startTime: string, timeZone = here()): string {
  const midnight = Temporal.Instant.fromEpochMilliseconds(new Date(startTime).getTime() + MINUTE_MS)
    .toZonedDateTimeISO(timeZone)
    .round({ smallestUnit: "day" });
  return new Date(midnight.epochMilliseconds - MINUTE_MS).toISOString();
}

/** `startTime`, the place of a deadline without a time, a number of days
 * later. */
export function dueDaysLater(startTime: string, days: number, timeZone = here()): string {
  const day = Temporal.Instant.from(startTime).toZonedDateTimeISO(timeZone).toPlainDate().add({ days });
  return dueAt(day.toString(), timeZone).toISOString();
}
