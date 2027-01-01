import { describe, it, expect } from "vitest";
import {
  EncryptedEnvelopeSchema,
  EventContentSchema,
  SealedEnvelopeSchema,
  KeyringEnvelopeSchema,
  RecurrenceRuleSchema,
  parseLocalTime,
  IsoDateTimeSchema,
  MAX_OCCURRENCE_OVERRIDES,
  inviteTitle,
} from "../src/index.js";

describe("EncryptedEnvelopeSchema", () => {
  it("accepts a well-formed envelope", () => {
    const envelope = {
      v: 1,
      algo: "xchacha20poly1305",
      keyId: "user-key-1",
      nonce: "bm9uY2U=",
      ciphertext: "Y2lwaGVydGV4dA==",
    };
    expect(EncryptedEnvelopeSchema.parse(envelope)).toEqual(envelope);
  });

  it("rejects an envelope missing ciphertext", () => {
    const bad = {
      v: 1,
      algo: "xchacha20poly1305",
      keyId: "user-key-1",
      nonce: "bm9uY2U=",
    };
    expect(() => EncryptedEnvelopeSchema.parse(bad)).toThrow();
  });

  it("rejects an unknown algo", () => {
    const bad = {
      v: 1,
      algo: "aes-cbc",
      keyId: "user-key-1",
      nonce: "bm9uY2U=",
      ciphertext: "Y2lwaGVydGV4dA==",
    };
    expect(() => EncryptedEnvelopeSchema.parse(bad)).toThrow();
  });
});

describe("EventContentSchema", () => {
  it("needs no start, but whatever belongs to one does", () => {
    const goal = { title: "Learn Spanish" };
    for (const deadline of ["2027-01-14", "2027-01-14T16:00:00.000Z"]) {
      expect(EventContentSchema.parse({ ...goal, deadline })).toEqual({ ...goal, deadline });
    }
    for (const deadline of ["2027-02-30", "14 January", ""]) {
      expect(EventContentSchema.safeParse({ ...goal, deadline }).success, deadline).toBe(false);
    }
    expect(EventContentSchema.parse(goal)).toEqual(goal);
    expect(EventContentSchema.safeParse({ ...goal, important: true, continuous: false }).success).toBe(true);
    const at = "2027-01-05T09:00:00.000Z";
    for (const more of [
      { endTime: at },
      { continuous: true },
      { recurrence: { freq: "DAILY", interval: 1 } },
      { skippedOccurrences: [at] },
      { occurrenceOverrides: [{ occurrence: at, startTime: at }] },
    ]) {
      expect(EventContentSchema.safeParse({ ...goal, ...more }).success, JSON.stringify(more)).toBe(false);
    }
  });

  it("accepts valid plaintext event content", () => {
    const content = {
      title: "Team sync",
      startTime: new Date().toISOString(),
      endTime: new Date(Date.now() + 3600_000).toISOString(),
    };
    expect(EventContentSchema.parse(content)).toEqual(content);
  });

  it("rejects an empty title", () => {
    expect(() =>
      EventContentSchema.parse({
        title: "",
        startTime: new Date().toISOString(),
        endTime: new Date().toISOString(),
      })
    ).toThrow();
  });

  it("rejects an end time before the start time", () => {
    expect(() =>
      EventContentSchema.parse({
        title: "Backwards event",
        startTime: "2026-08-01T10:00:00.000Z",
        endTime: "2026-08-01T09:00:00.000Z",
      })
    ).toThrow(/endTime must be after startTime/);
  });

  it("rejects an end time equal to the start time", () => {
    expect(() =>
      EventContentSchema.parse({
        title: "Zero-length event",
        startTime: "2026-08-01T10:00:00.000Z",
        endTime: "2026-08-01T10:00:00.000Z",
      })
    ).toThrow();
  });

  it("accepts a recurrence rule for an arbitrary interval (every 37 minutes)", () => {
    const parsed = EventContentSchema.parse({
      title: "Custom interval reminder",
      startTime: "2026-08-01T09:00:00.000Z",
      endTime: "2026-08-01T09:05:00.000Z",
      recurrence: { freq: "MINUTELY", interval: 37 },
    });
    expect(parsed.recurrence).toEqual({ freq: "MINUTELY", interval: 37 });
  });

  it("accepts a recurrence rule for every weekday", () => {
    const parsed = EventContentSchema.parse({
      title: "Daily standup",
      startTime: "2026-08-03T09:00:00.000Z",
      endTime: "2026-08-03T09:15:00.000Z",
      recurrence: { freq: "WEEKLY", interval: 1, byDay: ["MO", "TU", "WE", "TH", "FR"] },
    });
    expect(parsed.recurrence?.byDay).toEqual(["MO", "TU", "WE", "TH", "FR"]);
  });

  it("rejects a recurrence with a non-positive interval", () => {
    expect(() =>
      EventContentSchema.parse({
        title: "Bad recurrence",
        startTime: "2026-08-01T09:00:00.000Z",
        endTime: "2026-08-01T09:15:00.000Z",
        recurrence: { freq: "DAILY", interval: 0 },
      })
    ).toThrow();
  });
});

describe("optional end time", () => {
  it("accepts an event with no end time", () => {
    const parsed = EventContentSchema.parse({
      title: "Open ended",
      startTime: "2026-08-01T09:00:00.000Z",
    });
    expect(parsed.endTime).toBeUndefined();
  });

  it("still rejects an end before the start when one is given", () => {
    expect(() =>
      EventContentSchema.parse({
        title: "Backwards",
        startTime: "2026-08-01T10:00:00.000Z",
        endTime: "2026-08-01T09:00:00.000Z",
      })
    ).toThrow(/endTime must be after startTime/);
  });

  it("accepts a fractional rank and an important flag", () => {
    const parsed = EventContentSchema.parse({
      title: "Ranked",
      startTime: "2026-08-01T09:00:00.000Z",
      rank: "V",
      important: true,
    });
    expect(parsed.rank).toBe("V");
    expect(parsed.important).toBe(true);
  });
});

describe("SealedEnvelopeSchema", () => {
  const envelope = {
    v: 1,
    algo: "xchacha20poly1305",
    keyId: "sealed",
    nonce: "bm9uY2U=",
    ciphertext: "Y2lwaGVydGV4dA==",
  };

  it("requires the ephemeral public key", () => {
    expect(() => SealedEnvelopeSchema.parse(envelope)).toThrow();
    expect(SealedEnvelopeSchema.parse({ ...envelope, epk: "ZXBr" }).epk).toBe("ZXBr");
  });
});

describe("KeyringEnvelopeSchema", () => {
  it("allows a keyring larger than a single event's cap", () => {
    const big = "A".repeat(200 * 1024);
    const envelope = { v: 1, algo: "xchacha20poly1305", keyId: "keyring", nonce: "bm9uY2U=", ciphertext: big };
    expect(() => EncryptedEnvelopeSchema.parse(envelope)).toThrow();
    expect(KeyringEnvelopeSchema.parse(envelope).ciphertext).toHaveLength(big.length);
  });
});

describe("RecurrenceRuleSchema calendar parts", () => {
  const ok = (rule: unknown) => RecurrenceRuleSchema.safeParse(rule).success;

  it("accepts the first Monday of every month, in a time zone", () => {
    expect(
      ok({ freq: "MONTHLY", interval: 1, byDay: ["MO"], bySetPos: [1], tzid: "Australia/Sydney" })
    ).toBe(true);
  });

  it("accepts the last day of every month and the last Friday of March", () => {
    expect(ok({ freq: "MONTHLY", byMonthDay: [-1] })).toBe(true);
    expect(ok({ freq: "YEARLY", byMonth: [3], byDay: ["FR"], bySetPos: [-1] })).toBe(true);
  });

  it("still accepts rules written before calendar parts existed", () => {
    expect(ok({ freq: "WEEKLY", interval: 1, byDay: ["MO", "WE"] })).toBe(true);
    expect(ok({ freq: "DAILY", interval: 3 })).toBe(true);
  });

  it("rejects calendar parts on rules that do not repeat by month or year", () => {
    expect(ok({ freq: "DAILY", byMonthDay: [1] })).toBe(false);
    expect(ok({ freq: "WEEKLY", byMonth: [1] })).toBe(false);
    expect(ok({ freq: "MINUTELY", byDay: ["MO"], bySetPos: [2] })).toBe(false);
  });

  it("rejects bySetPos without anything to pick from", () => {
    expect(ok({ freq: "MONTHLY", bySetPos: [1] })).toBe(false);
  });

  it("rejects out-of-range and zero values", () => {
    expect(ok({ freq: "MONTHLY", byMonthDay: [0] })).toBe(false);
    expect(ok({ freq: "MONTHLY", byMonthDay: [32] })).toBe(false);
    expect(ok({ freq: "YEARLY", byMonth: [13] })).toBe(false);
    expect(ok({ freq: "MONTHLY", byDay: ["MO"], bySetPos: [0] })).toBe(false);
    expect(ok({ freq: "MONTHLY", byMonthDay: [] })).toBe(false);
  });

  it("rejects a day that none of the chosen months has, which would never occur", () => {
    expect(ok({ freq: "YEARLY", byMonth: [2], byMonthDay: [30] })).toBe(false);
    expect(ok({ freq: "YEARLY", byMonth: [4, 6], byMonthDay: [-31] })).toBe(false);
    // February 29th does occur, in leap years; and one long month is enough.
    expect(ok({ freq: "YEARLY", byMonth: [2], byMonthDay: [29] })).toBe(true);
    expect(ok({ freq: "MONTHLY", byMonth: [2, 3], byMonthDay: [31] })).toBe(true);
  });

  it("rejects positions past the most days a month or year can offer", () => {
    expect(ok({ freq: "MONTHLY", byDay: ["MO"], bySetPos: [6] })).toBe(false);
    expect(ok({ freq: "MONTHLY", byDay: ["MO"], bySetPos: [-5] })).toBe(true);
    expect(ok({ freq: "MONTHLY", byMonthDay: [1, 15], bySetPos: [3] })).toBe(false);
    // Yearly without a month: every month's days are candidates.
    expect(ok({ freq: "YEARLY", byDay: ["MO"], bySetPos: [20] })).toBe(true);
    expect(ok({ freq: "YEARLY", byMonth: [3], byDay: ["MO"], bySetPos: [6] })).toBe(false);
  });

  it("rejects an unknown time zone", () => {
    expect(ok({ freq: "MONTHLY", byMonthDay: [1], tzid: "Mars/Olympus_Mons" })).toBe(false);
  });
});

describe("occurrenceOverrides", () => {
  const series = {
    title: "Standup",
    startTime: "2026-08-03T09:00:00.000Z",
    endTime: "2026-08-03T09:30:00.000Z",
    recurrence: { freq: "DAILY", interval: 1 },
  };

  it("accepts an occurrence moved to another time", () => {
    const override = {
      occurrence: "2026-08-05T09:00:00.000Z",
      startTime: "2026-08-05T15:00:00.000Z",
      endTime: "2026-08-05T16:00:00.000Z",
    };
    const parsed = EventContentSchema.parse({ ...series, occurrenceOverrides: [override] });
    expect(parsed.occurrenceOverrides).toEqual([override]);
  });

  it("accepts an open-ended override", () => {
    expect(() =>
      EventContentSchema.parse({
        ...series,
        occurrenceOverrides: [{ occurrence: "2026-08-05T09:00:00.000Z", startTime: "2026-08-05T15:00:00.000Z" }],
      })
    ).not.toThrow();
  });

  it("rejects an override that ends before it starts", () => {
    expect(() =>
      EventContentSchema.parse({
        ...series,
        occurrenceOverrides: [
          {
            occurrence: "2026-08-05T09:00:00.000Z",
            startTime: "2026-08-05T15:00:00.000Z",
            endTime: "2026-08-05T14:00:00.000Z",
          },
        ],
      })
    ).toThrow();
  });

  it("rejects two overrides of the same occurrence", () => {
    const override = { occurrence: "2026-08-05T09:00:00.000Z", startTime: "2026-08-05T15:00:00.000Z" };
    expect(() =>
      EventContentSchema.parse({
        ...series,
        occurrenceOverrides: [override, { ...override, startTime: "2026-08-05T16:00:00.000Z" }],
      })
    ).toThrow();
  });

  it("is bounded", () => {
    const many = Array.from({ length: MAX_OCCURRENCE_OVERRIDES + 1 }, (_, i) => {
      const iso = new Date(Date.UTC(2026, 7, 3 + i, 9)).toISOString();
      return { occurrence: iso, startTime: iso };
    });
    expect(() => EventContentSchema.parse({ ...series, occurrenceOverrides: many })).toThrow();
    expect(() =>
      EventContentSchema.parse({ ...series, occurrenceOverrides: many.slice(0, MAX_OCCURRENCE_OVERRIDES) })
    ).not.toThrow();
  });
});

// Behaviour that zod 4 changed, or could have, compared with zod 3.
describe("validation carried over from zod 3", () => {
  it("accepts UTC times with or without seconds, and nothing looser", () => {
    const ok = (s: unknown) => IsoDateTimeSchema.safeParse(s).success;
    for (const good of ["2026-08-01T10:00:00.000Z", "2026-08-01T10:00:00Z", "2026-08-01T10:00Z", "2024-02-29T00:00Z"]) {
      expect(ok(good), good).toBe(true);
    }
    for (const bad of [
      "2026-08-01",
      "2026-08-01T10:00:00",
      "2026-08-01T10:00:00+01:00",
      "2026-08-01T10:00+01:00",
      "2026-02-30T00:00Z",
      "2026-08-01T24:00Z",
      "",
      0,
    ]) {
      expect(ok(bad), String(bad)).toBe(false);
    }
  });

  it("fills in the interval and leaves absent optional fields out", () => {
    expect(RecurrenceRuleSchema.parse({ freq: "DAILY" })).toStrictEqual({ freq: "DAILY", interval: 1 });
    const content = { title: "Lunch", startTime: "2026-08-01T10:00:00.000Z" };
    expect(EventContentSchema.parse(content)).toStrictEqual(content);
  });

  it("strips unknown fields", () => {
    const content = { title: "Lunch", startTime: "2026-08-01T10:00:00.000Z" };
    expect(EventContentSchema.parse({ ...content, surprise: 1 })).toStrictEqual(content);
  });

  it("names the field in cross-field errors", () => {
    const paths = (r: ReturnType<typeof RecurrenceRuleSchema.safeParse>) => r.error?.issues.map((i) => i.path);
    expect(paths(RecurrenceRuleSchema.safeParse({ freq: "DAILY", byMonth: [1] }))).toEqual([["byMonth"]]);
    expect(paths(RecurrenceRuleSchema.safeParse({ freq: "YEARLY", byMonth: [2], byMonthDay: [1, 30] }))).toEqual([
      ["byMonthDay", 1],
    ]);
  });

  it("rejects whole numbers too large to be exact (new in zod 4)", () => {
    expect(RecurrenceRuleSchema.safeParse({ freq: "DAILY", interval: 2 ** 53 }).success).toBe(false);
    expect(RecurrenceRuleSchema.safeParse({ freq: "DAILY", count: 2 ** 53 }).success).toBe(false);
  });

  it("reports an oversized list once, not once per element (GHSA-mrhx-c7xc-m3w5)", () => {
    const result = RecurrenceRuleSchema.safeParse({ freq: "WEEKLY", byDay: Array(100_000).fill("XX") });
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]?.path).toEqual(["byDay"]);
  });
});

describe("several times a day", () => {
  const rule = { freq: "DAILY", interval: 1, tzid: "America/New_York", extraTimes: ["21:15", "12:00:30.5"] };
  const ok = (value: unknown) => RecurrenceRuleSchema.safeParse(value).success;

  it("reads local times, and nothing else", () => {
    expect(parseLocalTime("21:15")).toBe((21 * 60 + 15) * 60_000);
    expect(parseLocalTime("00:00:01.05")).toBe(1050);
    for (const bad of ["24:00", "7:30", "07:60", "07:30Z", "", 7, null]) expect(parseLocalTime(bad)).toBeNull();
  });

  it("takes up to eleven, each once, with a time zone, by the day or slower", () => {
    expect(ok(rule)).toBe(true);
    const hours = (n: number) => Array.from({ length: n }, (_, h) => `${String(h).padStart(2, "0")}:00`);
    expect(ok({ ...rule, extraTimes: hours(11) })).toBe(true);
    expect(ok({ ...rule, extraTimes: hours(12) })).toBe(false);
    expect(ok({ ...rule, extraTimes: ["21:15", "21:15:00"] })).toBe(false);
    expect(ok({ ...rule, tzid: undefined })).toBe(false);
    expect(ok({ ...rule, freq: "HOURLY" })).toBe(false);
    for (const freq of ["WEEKLY", "MONTHLY", "YEARLY"]) expect(ok({ ...rule, freq })).toBe(true);
  });

  it("doesn't take the start's own time", () => {
    const event = (startTime: string) => EventContentSchema.safeParse({ title: "Teeth", startTime, recurrence: rule }).success;
    expect(event("2027-06-07T11:30:00.000Z")).toBe(true);
    // 21:15 in New York.
    expect(event("2027-06-08T01:15:00.000Z")).toBe(false);
  });

  it("refuses an unknown zone or an unreadable start, without throwing", () => {
    const start = "2027-06-07T11:30:00.000Z";
    const event = (startTime: string, tzid: string) => EventContentSchema.safeParse({ title: "Teeth", startTime, recurrence: { ...rule, tzid } });
    expect(event(start, "Nowhere/Nope").success).toBe(false);
    expect(event("soon", rule.tzid).success).toBe(false);
    expect(event(start, rule.tzid).success).toBe(true);
  });
});

describe("inviteTitle", () => {
  it.each([
    ["Picnic", "Picnic"],
    ["  Picnic \n\t by the   lake ", "Picnic by the lake"],
    ["\u202eevil\u202c", "evil"],
    // Joins the emoji, and shapes letters in some languages.
    ["👩‍🚀 می‌خواهم", "👩‍🚀 می‌خواهم"],
    ["\u200b\u200d", ""],
    ["a".repeat(100), "a".repeat(100)],
    ["a".repeat(101), `${"a".repeat(99)}…`],
    [`${"a".repeat(98)}🎉🎉`, `${"a".repeat(98)}…`],
  ])("shows %j as %j", (title, shown) => {
    expect(inviteTitle(title)).toBe(shown);
    expect(inviteTitle(shown)).toBe(shown);
  });
});
