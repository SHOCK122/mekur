import { z } from "zod";

const withSeconds = z.iso.datetime();
const withoutSeconds = z.iso.datetime({ precision: -1 });

/**
 * A UTC ISO 8601 date and time, with or without seconds. Zod 4's own
 * datetime check requires seconds, where zod 3's didn't; content already
 * stored without them has to stay readable.
 */
export const IsoDateTimeSchema = z
  .string()
  .refine((s) => withSeconds.safeParse(s).success || withoutSeconds.safeParse(s).success, "Invalid datetime");

/**
 * EncryptedEnvelope is the ONLY shape in which user content (event titles,
 * descriptions, times, locations, etc.) ever leaves the client or is stored
 * server-side. The server persists and relays these opaquely; it never has
 * the key required to open them.
 */
export const EncryptedEnvelopeSchema = z.object({
  v: z.literal(1), // envelope format version, for future crypto migration
  algo: z.literal("xchacha20poly1305"),
  keyId: z.string().min(1).max(64), // identifies which key (user key or event key) encrypted this
  nonce: z.string().min(1).max(128), // base64
  // Bounded so a client can't store arbitrarily large blobs. 128KB of
  // base64 is far beyond any realistic event's encrypted content while
  // keeping worst-case row size and response size predictable.
  ciphertext: z.string().min(1).max(128 * 1024), // base64
});
export type EncryptedEnvelope = z.infer<typeof EncryptedEnvelopeSchema>;

/**
 * A recurrence rule, modeled after the widely-used iCalendar RRULE
 * subset (FREQ/INTERVAL/BYDAY/BYMONTHDAY/BYMONTH/BYSETPOS/COUNT/UNTIL)
 * rather than a bespoke format, so arbitrary intervals ("every 37
 * minutes"), "every weekday" (BYDAY=MO,TU,WE,TH,FR) and "the first Monday
 * of every month" (FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1) are all expressible
 * with one well-understood shape. Expansion into actual occurrences happens
 * client-side (see apps/web/src/lib/recurrence.ts) using the `rrule`
 * library; the server never interprets this -- it's just more content
 * inside the EncryptedEnvelope.
 */
export const RecurrenceFrequencySchema = z.enum([
  "MINUTELY",
  "HOURLY",
  "DAILY",
  "WEEKLY",
  "MONTHLY",
  "YEARLY",
]);
export type RecurrenceFrequency = z.infer<typeof RecurrenceFrequencySchema>;

export const WeekdaySchema = z.enum(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);
export type Weekday = z.infer<typeof WeekdaySchema>;

/** Frequencies whose repeats are calendar months or years. Only these
 * take the calendar parts below (`byMonthDay`, `byMonth`, `bySetPos`). */
const CALENDAR_FREQUENCIES: ReadonlySet<RecurrenceFrequency> = new Set(["MONTHLY", "YEARLY"]);

/** Longest each month can be, leap years included (index 0 = January). */
const MAX_DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const nonZeroInt = (min: number, max: number) =>
  z
    .number()
    .int()
    .min(min)
    .max(max)
    .refine((n) => n !== 0, "must not be 0");

/** True when `timeZone` names an IANA zone this runtime knows. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Most times of day one item can repeat at besides its start's. */
export const MAX_EXTRA_TIMES = 11;

const LOCAL_TIME = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/;

/** A time of day such as "21:15", in ms since midnight, or null when it
 * isn't one. Seconds and milliseconds are optional ("21:15:30.5"). */
export function parseLocalTime(time: unknown): number | null {
  const parts = typeof time === "string" ? LOCAL_TIME.exec(time) : null;
  if (!parts) return null;
  const [, hours, minutes, seconds = "0", fraction = ""] = parts;
  return (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, "0"));
}

export const RecurrenceRuleSchema = z
  .object({
    freq: RecurrenceFrequencySchema,
    interval: z.number().int().positive().default(1), // e.g. every 37 minutes -> freq MINUTELY, interval 37
    byDay: z.array(WeekdaySchema).max(7).optional(), // e.g. every weekday -> [MO,TU,WE,TH,FR]
    /** Days of the month; negative counts from the end (-1 = last day).
     * BYMONTHDAY. Monthly and yearly rules only. */
    byMonthDay: z.array(nonZeroInt(-31, 31)).min(1).max(31).optional(),
    /** Months of the year, 1 = January. BYMONTH. Monthly and yearly rules
     * only. */
    byMonth: z.array(z.number().int().min(1).max(12)).min(1).max(12).optional(),
    /** Which of each month's (or year's) matching days to keep: with
     * byDay [MO], 1 = first Monday, -1 = last. BYSETPOS. Monthly and
     * yearly rules only, and only together with byDay or byMonthDay. */
    bySetPos: z.array(nonZeroInt(-366, 366)).min(1).max(10).optional(),
    /** IANA zone the rule is evaluated in ("first Monday" depends on where
     * you are: 08:00 on a Monday in Sydney is a Sunday in UTC). Without it
     * the rule is evaluated in UTC, as rules always were. */
    tzid: z.string().min(1).max(64).refine(isValidTimeZone, "unknown time zone").optional(),
    /** More times of day the item repeats at, besides its start's: "brush
     * teeth" at 07:30 (the start) and 21:15 (here). Local times in `tzid`,
     * which is then required. Not BYHOUR and BYMINUTE, which combine every
     * hour with every minute. Every time falls on the same days and lasts
     * as long. On the first day, only those after the start's take place. */
    extraTimes: z
      .array(z.string().refine((time) => parseLocalTime(time) !== null, "not a time of day"))
      .min(1)
      .max(MAX_EXTRA_TIMES)
      .refine((times) => new Set(times.map(parseLocalTime)).size === times.length, "a time can only be listed once")
      .optional(),
    /** Stop after N occurrences. With `extraTimes`, after N of the days it
     * falls on, however many times each has. */
    count: z.number().int().positive().optional(),
    until: IsoDateTimeSchema.optional(), // stop after this date (mutually used with count, not both)
  })
  .superRefine((rule, ctx) => {
    const calendar = CALENDAR_FREQUENCIES.has(rule.freq);
    for (const part of ["byMonthDay", "byMonth", "bySetPos"] as const) {
      if (rule[part] !== undefined && !calendar) {
        ctx.addIssue({ code: "custom", path: [part], message: `${part} needs a monthly or yearly rule` });
      }
    }
    if (rule.extraTimes !== undefined) {
      if (rule.freq === "HOURLY" || rule.freq === "MINUTELY") {
        ctx.addIssue({ code: "custom", path: ["extraTimes"], message: "extraTimes needs a daily or slower rule" });
      } else if (rule.tzid === undefined) {
        ctx.addIssue({ code: "custom", path: ["extraTimes"], message: "extraTimes needs a time zone" });
      }
    }
    if (rule.bySetPos !== undefined && rule.byDay === undefined && rule.byMonthDay === undefined) {
      ctx.addIssue({ code: "custom", path: ["bySetPos"], message: "bySetPos needs byDay or byMonthDay" });
    }
    // Positions past the most days one month (or year) can offer would
    // never occur: there is no sixth Monday. (An upper bound -- byDay can
    // narrow byMonthDay further -- so expansion still guards the rest.)
    if (rule.bySetPos !== undefined) {
      const months = rule.byMonth?.length ?? (rule.freq === "YEARLY" ? 12 : 1);
      const perMonth = rule.byMonthDay ? rule.byMonthDay.length : 5 * (rule.byDay?.length ?? 0);
      rule.bySetPos.forEach((pos, i) => {
        if (Math.abs(pos) > months * perMonth) {
          ctx.addIssue({ code: "custom", path: ["bySetPos", i], message: "there are never that many matching days" });
        }
      });
    }
    // A day no allowed month has (February 30th) would never occur, and
    // expanding a rule that never matches walks to the year 9999.
    if (rule.byMonthDay !== undefined) {
      const longest = rule.byMonth ? Math.max(...rule.byMonth.map((m) => MAX_DAYS_IN_MONTH[m - 1] ?? 31)) : 31;
      rule.byMonthDay.forEach((day, i) => {
        if (Math.abs(day) > longest) {
          ctx.addIssue({ code: "custom", path: ["byMonthDay", i], message: "that day never occurs in these months" });
        }
      });
    }
  });
export type RecurrenceRule = z.infer<typeof RecurrenceRuleSchema>;

/** Most occurrences one series can have moved. Like everything else in an
 * event, overrides are rendered on every pan frame, so the list is
 * bounded rather than left to the ciphertext cap. */
export const MAX_OCCURRENCE_OVERRIDES = 200;

/**
 * One occurrence of a series moved to other times without touching the
 * rest -- the iCalendar RECURRENCE-ID concept. `occurrence` is the start
 * the series rule gives it (which identifies it, and stays fixed however
 * often it is moved); `startTime`/`endTime` are where it actually takes
 * place. With no end, that occurrence is a moment, or
 * open-ended if the series is continuous.
 *
 * Only times can differ: title, importance and the rest belong to the
 * series.
 */
export const OccurrenceOverrideSchema = z
  .object({
    occurrence: IsoDateTimeSchema,
    startTime: IsoDateTimeSchema,
    endTime: IsoDateTimeSchema.optional(),
  })
  .refine((o) => o.endTime === undefined || new Date(o.endTime) > new Date(o.startTime), {
    message: "endTime must be after startTime",
    path: ["endTime"],
  });
export type OccurrenceOverride = z.infer<typeof OccurrenceOverrideSchema>;

/** What a clock in `timeZone` reads at `instant`, in ms since midnight. */
function localTimeAt(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(instant);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return (read("hour") * 3600 + read("minute") * 60 + read("second")) * 1000 + instant.getUTCMilliseconds();
}

const whole = z.number().int();

/**
 * How to find what was checked off of a repeating item. Check-offs are kept
 * by day, in files of their own, one for each person. Whoever moves the item
 * can't change those of others, so the item says how far it was moved. An
 * item that was never moved, and whose repeat never changed, needs none of
 * this.
 *
 * Each entry is for the time since the repeat was last changed. Numbers count
 * the entry's `unit`: days, months or years since 1970, or milliseconds.
 */
export const HistoryEraSchema = z.object({
  /** Part of the name that check-offs are kept under. Never used again. */
  id: whole.min(0),
  /** When this repeat was chosen. Absent for the first one. */
  since: IsoDateTimeSchema.optional(),
  unit: z.enum(["day", "month", "year", "time"]),
  /** The series' first start when this repeat was chosen. */
  from: whole,
  /** How much later the series is now. */
  moved: whole.optional(),
  /** For "every few weeks", how many. */
  weeks: whole.min(2).optional(),
  /** Several times a day: each keeps the name it had first. */
  times: z.array(z.object({ at: z.string(), name: z.string().max(20), moved: whole.optional() })).max(MAX_EXTRA_TIMES + 1).optional(),
});
export type HistoryEra = z.infer<typeof HistoryEraSchema>;

/** Most changes of the repeat that are remembered. */
export const MAX_HISTORY_ERAS = 10;

/**
 * When an item is due: an instant or, without a time, a date. A date is due
 * by the end of that day, local time. It is stored as a date so that it
 * stays the same day in every time zone.
 */
export const DeadlineSchema = z.union([z.iso.date(), IsoDateTimeSchema]);

/** The longest a deadline can be after an occurrence starts. */
export const MAX_DUE_DAYS = 366;

/**
 * When each occurrence of something that repeats is due, from its start: a
 * number of local days later, by a time or by the end of that day. Or, for
 * repeats by the hour or minute, a number of minutes later.
 */
export const DueAfterSchema = z.union([
  z.strictObject({
    days: z.number().int().min(0).max(MAX_DUE_DAYS),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  }),
  z.strictObject({ minutes: z.number().int().min(1).max(MAX_DUE_DAYS * 24 * 60) }),
]);
export type DueAfter = z.infer<typeof DueAfterSchema>;

/** What an item can only have together with a start. */
export const START_FIELDS = [
  "endTime",
  "continuous",
  "recurrence",
  "dueAfter",
  "skippedOccurrences",
  "occurrenceOverrides",
  "history",
] as const;

/** One entry of a list. Its id is what ticking it refers to. Fields that a
 * version doesn't know are kept. */
export const ListEntrySchema = z.looseObject({ id: z.string().min(1).max(64), text: z.string().min(1).max(200) });
export type ListEntry = z.infer<typeof ListEntrySchema>;

/** Longest name of a shared tag, in UTF-16 units: room for 40 characters of
 * any kind. */
const MAX_TAG_LENGTH = 200;
export const MAX_SHARED_TAGS = 50;

/**
 * The plaintext shape of an event, as it exists only on the client after
 * decryption. This is what gets encrypted into an EncryptedEnvelope before
 * ever touching the network.
 */
export const EventContentSchema = z
  .object({
    title: z.string().min(1).max(500),
    description: z.string().max(10_000).optional(),
    location: z.string().max(500).optional(),
    /** Without a start the item is a goal: it is on no day, and none of
     * START_FIELDS apply. */
    startTime: IsoDateTimeSchema.optional(),
    /** Optional. With no end, an item is a **moment** by default: it
     * happens at its start and doesn't run on. */
    endTime: IsoDateTimeSchema.optional(),
    /** Only meaningful with no end: the item is **continuous** instead of
     * a moment. On the timeline it extends to the edge of the view and
     * fades toward the future rather than claiming a definite finish.
     * Items stored before this flag existed read as moments (an owner
     * decision, docs/DECISIONS.md). Encrypted with the rest, so the server
     * learns nothing from it. */
    continuous: z.boolean().optional(),
    /** Fractional ordering rank. Determines how far from the timeline's
     * base an event stacks when it overlaps others. Unique per event, so
     * stacking order is never ambiguous. Optional so events created
     * before fractional ordering still parse; the timeline assigns one at
     * render time until the event is next saved. */
    rank: z.string().min(1).optional(),
    /** Importance is deliberately separate from rank: it changes styling
     * only, never position. Folding it into the sort key would reintroduce
     * ties inside each importance group. */
    important: z.boolean().optional(),
    /** Not on items that repeat: those have `dueAfter`. Encrypted with the
     * rest. */
    deadline: DeadlineSchema.optional(),
    /** Only on items that repeat. */
    dueAfter: DueAfterSchema.optional(),
    /** The names of the tags that someone chose to share with everyone who
     * has the item. All other tags stay in the keyring of whoever made them. */
    tags: z.array(z.string().min(1).max(MAX_TAG_LENGTH)).max(MAX_SHARED_TAGS).optional(),
    /** With this, even if it is empty, the item is a list. What is ticked
     * isn't in it: that is kept with the check-offs. */
    entries: z.array(ListEntrySchema).max(500).optional(),
    recurrence: RecurrenceRuleSchema.optional(),
    /** Occurrences of a recurring series that have been skipped, by their
     * start time. This is the iCalendar EXDATE concept: the series rule is
     * unchanged and no extra rows are created -- specific occurrences are
     * simply excluded when the rule is expanded.
     *
     * It lives inside the encrypted envelope, so everyone holding the
     * event's key sees the same exceptions. A view-level override would be
     * cheaper but would let two people disagree about when a shared
     * meeting is. */
    skippedOccurrences: z.array(IsoDateTimeSchema).optional(),
    /** Occurrences moved to other times (see OccurrenceOverrideSchema).
     * Encrypted with the rest, for the same reason as skips: everyone
     * sharing the series must agree when each meeting is. */
    occurrenceOverrides: z
      .array(OccurrenceOverrideSchema)
      .max(MAX_OCCURRENCE_OVERRIDES)
      .refine(
        // Compared by instant, as in expansion.
        (list) => new Set(list.map((o) => new Date(o.occurrence).getTime())).size === list.length,
        "an occurrence can only be moved once"
      )
      .optional(),
    history: z.array(HistoryEraSchema).max(MAX_HISTORY_ERAS).optional(),
  })
  .refine(
    // Only meaningful when an end exists; an open-ended event cannot end
    // before it starts.
    (event) =>
      event.endTime === undefined ||
      event.startTime === undefined ||
      new Date(event.endTime) > new Date(event.startTime),
    {
      message: "endTime must be after startTime",
      path: ["endTime"],
    }
  )
  .refine(
    ({ startTime, recurrence }) => {
      if (!startTime || !recurrence?.extraTimes || !recurrence.tzid) return true;
      const start = localTimeAt(new Date(startTime), recurrence.tzid);
      return !recurrence.extraTimes.some((time) => parseLocalTime(time) === start);
    },
    { message: "the start's own time can't be an extra time", path: ["recurrence", "extraTimes"] }
  )
  .refine((event) => event.deadline === undefined || event.recurrence === undefined, {
    message: "an item that repeats can't have a deadline",
    path: ["deadline"],
  })
  .refine((event) => event.dueAfter === undefined || event.recurrence !== undefined, {
    message: "only an item that repeats can have this",
    path: ["dueAfter"],
  })
  .superRefine((event, ctx) => {
    if (event.startTime !== undefined) return;
    for (const field of START_FIELDS) {
      if (event[field] !== undefined && event[field] !== false) {
        ctx.addIssue({ code: "custom", path: [field], message: "needs a start" });
      }
    }
  });
export type EventContent = z.infer<typeof EventContentSchema>;

/**
 * An envelope sealed to one recipient's X25519 public key with a fresh
 * ephemeral keypair (see packages/crypto's sealToRecipient). `epk` is the
 * ephemeral public key: needed to open the envelope, and linked to no
 * account, so the server relaying it learns nothing about the sender.
 * Used for inbox delivery, where the server deliberately records no sender.
 */
export const SealedEnvelopeSchema = EncryptedEnvelopeSchema.extend({
  epk: z.string().min(1).max(64),
});
export type SealedEnvelope = z.infer<typeof SealedEnvelopeSchema>;

export const MAX_KEYRING_CIPHERTEXT = 1024 * 1024;

/**
 * The keyring is one envelope holding every capability an account has, so
 * it outgrows the per-event ciphertext cap. 1 MiB of base64 holds about
 * 3,000 items, or 2,000 that each have a tag and are under another.
 */
export const KeyringEnvelopeSchema = EncryptedEnvelopeSchema.extend({
  ciphertext: z.string().min(1).max(MAX_KEYRING_CIPHERTEXT),
});

/** Most events that one batch read can ask for. */
export const BATCH_READ_LIMIT = 500;

/** The id the server gives an event. */
export const EventIdSchema = z.guid();

/** Longest capability token the server accepts. Its own are 43 characters. */
export const MAX_CAPABILITY_TOKEN_LENGTH = 128;

/** A capability token. It travels in a header, so only base64url is allowed. */
export const CapabilityTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(MAX_CAPABILITY_TOKEN_LENGTH);

/** A 256-bit key as this app writes it: base64, with exactly one spelling
 * for each key, so keys can be compared as strings. */
export const Base64KeySchema = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);

/** What gives access to one event, as it arrives in an invitation or an
 * event code. Fields this version doesn't know are ignored: newer versions
 * may add some. One of them, `itemKind`, says what it is for if that isn't an
 * event, and has to be looked at first (`apps/web/src/lib/itemKind.ts`). */
export const SharedCapabilitySchema = z.object({
  // One spelling per event, as the server writes it.
  eventId: EventIdSchema.toLowerCase(),
  viewToken: CapabilityTokenSchema,
  editToken: CapabilityTokenSchema.optional(),
  eventKey: Base64KeySchema,
});
export type SharedCapability = z.infer<typeof SharedCapabilitySchema>;

/** Longest name shown for a person. Matches the limit at registration. */
export const MAX_PERSON_NAME_LENGTH = 200;
const PersonNameSchema = z.string().min(1).max(MAX_PERSON_NAME_LENGTH);

/** Most items that one invitation can bring along. With this many it still
 * fits well within what the server accepts. */
export const MAX_NESTED_IN_INVITE = 100;

/** An item that comes along because it is under the one shared. */
export const NestedItemSchema = SharedCapabilitySchema.omit({ editToken: true }).extend({
  /** The item it is under: the one shared, or one earlier in the list. */
  parent: EventIdSchema.toLowerCase(),
  /** A kind this version doesn't know can't be used. */
  itemKind: z.undefined().optional(),
});
export type NestedItem = z.infer<typeof NestedItemSchema>;

/** Longest title in an invitation. The event has the whole one. */
export const MAX_INVITE_TITLE_LENGTH = 100;

/** A title as an invitation shows it: on one line, cut to a sensible length,
 * and without characters that turn the text around it. Empty when there is
 * nothing to see in it. Both sides use it: the sender's app isn't trusted. */
export function inviteTitle(title: string): string {
  const line = title
    .replace(/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[^\p{C}\p{Z}\p{M}]/u.test(line)) return "";
  if (line.length <= MAX_INVITE_TITLE_LENGTH) return line;
  // Never half of a character that takes two places.
  return `${line.slice(0, MAX_INVITE_TITLE_LENGTH - 1).replace(/\p{Cs}$/u, "").trimEnd()}…`;
}

/** An invitation, as it is sealed to the invited person. */
export const EventInviteSchema = SharedCapabilitySchema.extend({
  kind: z.literal("event-invite"),
  /** Self-described name, present only on named invites. Bound to the
   * sender's verified key, but the *name* is whatever they chose to send. */
  fromDisplayName: PersonNameSchema.optional(),
  fromUsername: PersonNameSchema.optional(),
  viaCode: z.boolean(),
  /** What the event was called and when it started as this was sent, on named
   * invites. Only to say what it is for. The title is empty when the event has
   * none, and absent in older invites. */
  title: z.string().transform(inviteTitle).optional().catch(undefined),
  startTime: IsoDateTimeSchema.optional().catch(undefined),
  /** In order. One that can't be used is null, and doesn't stop the rest. */
  nested: z.array(NestedItemSchema.nullable().catch(null)).max(MAX_NESTED_IN_INVITE).optional().catch(undefined),
});
export type EventInvite = z.infer<typeof EventInviteSchema>;
