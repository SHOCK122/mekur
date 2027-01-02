import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EventContent, RecurrenceRule } from "@schedule-app/shared";
import {
  exceptionsFollowingStart,
  expandOccurrences,
  followStart,
  startingUnderPointer,
  withLocalTime,
  withUnit,
  type SeriesFields,
} from "../src/lib/recurrence.js";
import { applyTimelineChange, changedFields, moveEvent, resizeEvent } from "../src/lib/timelineInteraction.js";
import { mergeChanges } from "../src/lib/mergeChanges.js";

/** Daily and weekly repeats on a device in New York, where the clocks go
 * forward on 2027-03-14 and back on 2027-11-07. Both are still to come:
 * should the rules there change, take a past year. */
const NEW_YORK = "America/New_York";
const deviceZone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = NEW_YORK;
});
afterAll(() => {
  if (deviceZone === undefined) delete process.env.TZ;
  else process.env.TZ = deviceZone;
});

/** A local time in New York, as an ISO instant. */
const ny = (local: string) => new Date(Temporal.PlainDateTime.from(local).toZonedDateTime(NEW_YORK).epochMilliseconds).toISOString();
const local = (date: Date) =>
  Temporal.Instant.fromEpochMilliseconds(date.getTime()).toZonedDateTimeISO(NEW_YORK).toPlainDateTime().toString({ smallestUnit: "minute" });
const expand = (event: SeriesFields, from: string, to: string) =>
  expandOccurrences(event, new Date(ny(from)), new Date(ny(to)), { includeSkipped: true });
const starts = (event: SeriesFields, from: string, to: string) => expand(event, from, to).map((o) => local(o.start));
const daily: RecurrenceRule = { freq: "DAILY", interval: 1 };
const weekly: RecurrenceRule = { freq: "WEEKLY", interval: 1 };

describe("daily and weekly repeats keep their local time", () => {
  it("every day at 07:00, across both changes of clocks", () => {
    const start = ny("2027-03-01T07:00");
    const event = { startTime: start, recurrence: withLocalTime(daily, new Date(start)) };
    expect(event.recurrence.tzid).toBe(NEW_YORK);
    expect(starts(event, "2027-03-13T00:00", "2027-03-16T00:00")).toEqual(["2027-03-13T07:00", "2027-03-14T07:00", "2027-03-15T07:00"]);
    expect(starts(event, "2027-11-06T00:00", "2027-11-09T00:00")).toEqual(["2027-11-06T07:00", "2027-11-07T07:00", "2027-11-08T07:00"]);
  });

  it("every Friday at 13:15, across both changes of clocks", () => {
    const start = ny("2027-03-05T13:15");
    const event = { startTime: start, recurrence: withLocalTime(weekly, new Date(start)) };
    expect(starts(event, "2027-03-10T00:00", "2027-03-21T00:00")).toEqual(["2027-03-12T13:15", "2027-03-19T13:15"]);
    expect(starts(event, "2027-11-01T00:00", "2027-11-13T00:00")).toEqual(["2027-11-05T13:15", "2027-11-12T13:15"]);
  });

  it("weekdays at 20:00 never fall on a weekend", () => {
    const event = {
      startTime: ny("2027-03-01T20:00"),
      recurrence: { ...weekly, byDay: ["MO", "TU", "WE", "TH", "FR"] as RecurrenceRule["byDay"], tzid: NEW_YORK },
    };
    const all = expand(event, "2027-03-01T00:00", "2027-12-01T00:00");
    expect(all).toHaveLength(197);
    expect(all.every((o) => ![0, 6].includes(o.start.getDay()) && o.start.getHours() === 20)).toBe(true);
  });

  it("moves a time the clocks skip forward, rather than leaving it out", () => {
    const event = { startTime: ny("2027-03-01T02:30"), recurrence: { ...daily, tzid: NEW_YORK } };
    expect(starts(event, "2027-03-13T00:00", "2027-03-16T00:00")).toEqual(["2027-03-13T02:30", "2027-03-14T03:30", "2027-03-15T02:30"]);
  });
});

describe("a rule gaining its time zone", () => {
  const evening = new Date(ny("2027-03-01T20:00")); // A Monday; Tuesday in UTC.

  it("keeps the local days its occurrences fall on", () => {
    const days = { ...weekly, byDay: ["MO", "TU"] as RecurrenceRule["byDay"] };
    const zoned = withLocalTime(days, evening);
    expect(zoned).toEqual({ ...days, byDay: ["SU", "MO"], tzid: NEW_YORK });
    const [before, after] = [days, zoned].map((recurrence) =>
      starts({ startTime: evening.toISOString(), recurrence }, "2027-03-01T00:00", "2027-03-13T00:00")
    );
    expect(after).toEqual(before);
    // In the morning the days are the same.
    expect(withLocalTime(days, new Date(ny("2027-03-01T07:00"))).byDay).toEqual(["MO", "TU"]);
  });

  it("leaves a fortnightly rule whose days would part ways as it is", () => {
    // Monday and Wednesday in UTC: Sunday and Tuesday here, a week apart.
    const apart = { ...weekly, interval: 2, byDay: ["MO", "WE"] as RecurrenceRule["byDay"] };
    expect(withLocalTime(apart, evening)).toBe(apart);
    const together = { ...weekly, interval: 2, byDay: ["TU", "TH"] as RecurrenceRule["byDay"] };
    expect(withLocalTime(together, evening)).toEqual({ ...together, byDay: ["MO", "WE"], tzid: NEW_YORK });
  });

  it("happens when the start moves, but not when it doesn't", () => {
    const later = new Date(evening.getTime() + 60_000);
    expect(followStart(daily, evening, later)).toEqual({ ...daily, tzid: NEW_YORK });
    expect(followStart(daily, evening, evening)).toBe(daily);
    const london = { ...daily, tzid: "Europe/London" };
    expect(followStart(london, evening, later)).toBe(london);
    expect(followStart({ ...daily, tzid: "Nowhere/Nope" }, evening, later).tzid).toBe(NEW_YORK);
  });

  it("is only for days and weeks; other units drop the zone or bring their own", () => {
    const hourly: RecurrenceRule = { freq: "HOURLY", interval: 1 };
    expect(withLocalTime(hourly, evening)).toBe(hourly);
    expect(withUnit({ ...daily, tzid: NEW_YORK }, "HOURLY", evening)).toEqual(hourly);
    expect(withUnit(hourly, "WEEKLY", evening)).toEqual({ ...weekly, tzid: NEW_YORK });
    expect(withUnit({ ...daily, tzid: NEW_YORK }, "MINUTELY", null)).toEqual({ freq: "MINUTELY", interval: 1 });
    expect(withUnit({ ...daily, tzid: "Europe/London" }, "MONTHLY", evening).tzid).toBe("Europe/London");
    // Chosen days are dropped with the unit they were chosen for.
    const days = { ...weekly, byDay: ["MO"] as RecurrenceRule["byDay"], tzid: NEW_YORK };
    expect(withUnit(days, "HOURLY", evening)).toEqual(hourly);
    expect(withUnit(days, "DAILY", evening)).toEqual({ ...daily, tzid: NEW_YORK });
  });
});

describe("skips and moves of a series that gains its time zone", () => {
  // 07:00 in winter. Without a zone, 08:00 from March to November.
  const start = ny("2027-03-01T07:00");
  const event: SeriesFields = {
    startTime: start,
    endTime: ny("2027-03-01T07:30"),
    recurrence: daily,
    skippedOccurrences: [ny("2027-03-10T07:00"), ny("2027-03-20T08:00"), ny("2027-12-01T07:00")],
    occurrenceOverrides: [{ occurrence: ny("2027-04-01T08:00"), startTime: ny("2027-04-01T15:00") }],
  };
  const zoned = { ...daily, tzid: NEW_YORK };
  const exceptions = (series: SeriesFields) => {
    const all = expandOccurrences(series, new Date(ny("2027-03-01T00:00")), new Date(ny("2027-12-31T00:00")), { includeSkipped: true });
    return {
      skipped: all.filter((o) => o.skipped).map((o) => local(o.start)),
      moved: all.filter((o) => o.moved).map((o) => [local(o.recurrenceId), local(o.start)]),
    };
  };
  const carried = {
    skipped: ["2027-03-10T07:00", "2027-03-20T07:00", "2027-12-01T07:00"],
    moved: [["2027-04-01T07:00", "2027-04-01T15:00"]],
  };

  it("are carried along when the start stays", () => {
    const next = { ...event, recurrence: zoned, ...exceptionsFollowingStart(event, start, zoned) };
    expect(exceptions(next)).toEqual(carried);
  });

  it("are carried along when something else about the repeat changes too", () => {
    const until = { ...zoned, until: ny("2027-12-20T23:59") };
    expect(exceptions({ ...event, recurrence: until, ...exceptionsFollowingStart(event, start, until) })).toEqual(carried);
  });

  it("are carried along when the start moves", () => {
    const next = applyTimelineChange(event, { startTime: ny("2027-03-01T09:00"), endTime: ny("2027-03-01T09:30") }, null);
    expect(next.recurrence).toEqual(zoned);
    expect(exceptions(next)).toEqual({
      skipped: ["2027-03-10T09:00", "2027-03-20T09:00", "2027-12-01T09:00"],
      moved: [["2027-04-01T09:00", "2027-04-01T15:00"]],
    });
  });

  it("are carried along on chosen weekdays, to the days they fall on", () => {
    const evenings: SeriesFields = {
      startTime: ny("2027-03-01T20:00"),
      recurrence: { ...weekly, byDay: ["TU", "TH"] }, // In UTC: Monday and Wednesday here.
      skippedOccurrences: [ny("2027-03-24T21:00")],
    };
    const next = applyTimelineChange(evenings, { startTime: ny("2027-03-01T19:00") }, null);
    expect(next.recurrence?.byDay).toEqual(["MO", "WE"]);
    expect(exceptions(next).skipped).toEqual(["2027-03-24T19:00"]);
  });

  it("go back again when the change is undone after another device's", () => {
    const next = { title: "Pills", ...applyTimelineChange(event, { startTime: ny("2027-03-01T09:00"), endTime: ny("2027-03-01T09:30") }, null) };
    const { startTime, endTime, recurrence, skippedOccurrences, occurrenceOverrides } = event;
    const undo = { startTime, endTime, recurrence, skippedOccurrences, occurrenceOverrides };
    const latest = { ...next, skippedOccurrences: [...next.skippedOccurrences!, ny("2027-05-01T09:00")] };
    const result = { ...latest, ...mergeChanges(next, undo, latest) };
    expect(result.recurrence).toEqual(daily);
    expect(exceptions(result).skipped).toEqual(["2027-03-10T07:00", "2027-03-20T08:00", "2027-05-01T08:00", "2027-12-01T07:00"]);
  });

  it("include those another device added meanwhile", () => {
    const base = { title: "Pills", ...event };
    const latest = { ...base, skippedOccurrences: [...event.skippedOccurrences!, ny("2027-05-01T08:00")] };
    const mine = { recurrence: zoned, ...exceptionsFollowingStart(base, start, zoned) };
    const result = { ...latest, ...mergeChanges(base, mine, latest) };
    expect(exceptions(result).skipped).toEqual(["2027-03-10T07:00", "2027-03-20T07:00", "2027-05-01T07:00", "2027-12-01T07:00"]);
  });
});

describe("a zone gained or lost here, and a repeat changed on another device", () => {
  const HOUR = 3_600_000;
  const zoned = { ...daily, tzid: NEW_YORK };
  const until = ny("2027-12-20T23:59");
  const pills: EventContent = {
    title: "Pills",
    startTime: ny("2027-01-04T07:00"),
    endTime: ny("2027-01-04T07:30"),
    recurrence: daily,
    skippedOccurrences: [ny("2027-07-07T08:00")],
  };
  /** The event after the other device saved `theirs`, then this one `mine`. */
  const both = (base: EventContent, theirs: Partial<EventContent>, mine: Partial<EventContent>): EventContent => {
    const latest = { ...base, ...theirs };
    return { ...latest, ...mergeChanges(base, mine, latest) };
  };
  /** What dragging the 5 July occurrence by `delta` changes. */
  const drag = (delta: number) => {
    const next = startingUnderPointer(pills, new Date(ny("2027-07-05T08:00")), moveEvent({ startTime: pills.startTime, endTime: pills.endTime! }, delta));
    return changedFields(pills, applyTimelineChange(pills, { ...next, endTime: next.endTime ?? undefined }, null));
  };
  const undoing = (before: EventContent, after: EventContent) => changedFields(after, before);

  it("keeps their repeat when a drag only gains the zone", () => {
    const mine = drag(-HOUR);
    expect(mine).toEqual({ recurrence: zoned, skippedOccurrences: [ny("2027-07-07T07:00")] });
    const result = both(pills, { recurrence: { ...daily, interval: 3, until } }, mine);
    expect(result.recurrence).toEqual({ ...zoned, interval: 3, until });
    expect(result.skippedOccurrences).toEqual([ny("2027-07-07T07:00")]);
    // They gained a zone of their own.
    const london = { ...daily, interval: 3, tzid: "Europe/London" };
    expect(both(pills, { recurrence: london }, mine).recurrence).toEqual(london);
    const hourly: RecurrenceRule = { freq: "HOURLY", interval: 5 };
    expect(both(pills, { recurrence: hourly }, mine).recurrence).toEqual(hourly);
  });

  it("keeps their repeat when an undo loses the zone again", () => {
    for (const delta of [HOUR, -HOUR]) {
      const dragged = { ...pills, ...drag(delta) };
      const undo = undoing(pills, dragged);
      const result = both(dragged, { recurrence: { ...zoned, interval: 2, until } }, undo);
      expect(result.startTime).toBe(pills.startTime);
      expect(result.recurrence).toEqual({ ...daily, interval: 2, until });
      expect(result.skippedOccurrences).toEqual(pills.skippedOccurrences);
      const monthly: RecurrenceRule = { freq: "MONTHLY", interval: 1, byMonthDay: [4], tzid: NEW_YORK };
      expect(both(dragged, { recurrence: monthly }, undo).recurrence).toEqual(monthly);
      // Already lost there too: it isn't gained again.
      expect(both(dragged, { recurrence: { ...daily, interval: 2 } }, undo).recurrence).toEqual({ ...daily, interval: 2 });
    }
  });

  it("doesn't bring back a repeat they removed", () => {
    expect(both(pills, { recurrence: undefined }, drag(-HOUR)).recurrence).toBeUndefined();
    for (const delta of [HOUR, -HOUR]) {
      const dragged = { ...pills, ...drag(delta) };
      expect(both(dragged, { recurrence: undefined }, undoing(pills, dragged)).recurrence).toBeUndefined();
    }
  });

  it("does so on chosen weekdays, though the date in UTC differs between the starts", () => {
    const evenings: EventContent = {
      title: "Choir",
      startTime: ny("2027-03-01T18:00"), // Monday, also in UTC. 20:00 is Tuesday there.
      recurrence: { ...weekly, byDay: ["MO", "WE"] },
      skippedOccurrences: [ny("2027-03-24T19:00")],
    };
    const dragged = { ...evenings, ...changedFields(evenings, applyTimelineChange(evenings, { startTime: ny("2027-03-01T20:00") }, null)) };
    expect(dragged.recurrence).toEqual({ ...weekly, byDay: ["MO", "WE"], tzid: NEW_YORK });
    const theirs = {
      recurrence: { freq: "WEEKLY" as const, interval: 1, byDay: dragged.recurrence!.byDay, tzid: NEW_YORK, until },
      skippedOccurrences: [...dragged.skippedOccurrences!, ny("2027-03-10T20:00")],
    };
    const result = both(dragged, theirs, undoing(evenings, dragged));
    expect(result.recurrence).toEqual({ ...evenings.recurrence, until });
    expect(result.skippedOccurrences).toEqual([ny("2027-03-24T19:00"), ny("2027-03-10T18:00")]);
  });

  it("refuses a repeat chosen here when another was chosen there", () => {
    const mine = { recurrence: { ...zoned, interval: 4 } };
    expect(() => both(pills, { recurrence: { ...daily, interval: 3, until } }, mine)).toThrow(/the repeat/);
    expect(both(pills, { title: "Vitamins" }, mine).recurrence).toEqual(mine.recurrence);
  });
});

describe("a series moved past its end as it gains its time zone", () => {
  const DAY = 24 * 3_600_000;
  const until = ny("2027-03-12T23:59:59");
  /** Every day at 07:00 until just before the clocks go forward; the 11th
   * is skipped. */
  const pills: EventContent = {
    title: "Pills",
    startTime: ny("2027-03-10T07:00"),
    endTime: ny("2027-03-10T07:30"),
    recurrence: { ...daily, until },
    skippedOccurrences: [ny("2027-03-11T07:00")],
  };
  const both = (base: EventContent, theirs: Partial<EventContent>, mine: Partial<EventContent>): EventContent => {
    const latest = { ...base, ...theirs };
    return { ...latest, ...mergeChanges(base, mine, latest) };
  };
  /** What dragging the occurrence on the 12th by some days changes. */
  const drag = (base: EventContent, days: number) => {
    const picked = new Date(ny("2027-03-12T07:00"));
    const next = startingUnderPointer(base, picked, moveEvent({ startTime: base.startTime, endTime: base.endTime! }, days * DAY));
    return changedFields(base, applyTimelineChange(base, { ...next, endTime: next.endTime ?? undefined }, null));
  };
  const shown = (event: EventContent) =>
    expandOccurrences(event, new Date(ny("2027-01-01T00:00")), new Date(ny("2027-12-31T00:00"))).map((o) => local(o.start));

  it("keeps one occurrence, on the new local time, and its skip", () => {
    const moved = { ...pills, ...drag(pills, 5) };
    expect(moved.recurrence!.tzid).toBe(NEW_YORK);
    // The clocks changed between the 10th and the 17th.
    expect(shown(moved)).toHaveLength(1);
    expect(local(new Date(moved.recurrence!.until!))).toBe(`${shown(moved)[0]!.slice(0, 10)}T23:59`);
    expect(moved.skippedOccurrences).toHaveLength(1);
  });

  it("extends past a skipped first occurrence", () => {
    const first = { ...pills, skippedOccurrences: [pills.startTime] };
    const moved = { ...first, ...drag(first, 5) };
    expect(moved.skippedOccurrences!.map((s) => local(new Date(s)))).toEqual([local(new Date(moved.startTime))]);
    expect(shown(moved)).toHaveLength(1);
    expect(shown(moved)[0]!.slice(0, 10)).toBe(local(new Date(Date.parse(moved.startTime) + DAY)).slice(0, 10));
  });

  it("uses the rule the move was worked out for, also when the start stays", () => {
    const zoned = { ...daily, tzid: NEW_YORK, until };
    const next = applyTimelineChange(pills, { startTime: pills.startTime, endTime: pills.endTime, recurrence: zoned }, null);
    expect(next.recurrence).toEqual(zoned);
    // A rule with another zone or interval isn't replaced by one that follows the start.
    const later = applyTimelineChange(pills, { startTime: ny("2027-03-20T07:00"), recurrence: { ...zoned, interval: 2 } }, null);
    expect(later.recurrence).toMatchObject({ interval: 2, tzid: NEW_YORK, until: ny("2027-03-20T23:59:59") });
  });

  it("takes along a skip made elsewhere, and keeps a repeat changed there", () => {
    const mine = drag(pills, 5);
    const alone = { ...pills, ...mine };
    const skips = [...pills.skippedOccurrences!, ny("2027-03-10T07:00")];
    const result = both(pills, { skippedOccurrences: skips }, mine);
    expect(result.recurrence!.tzid).toBe(NEW_YORK);
    expect(result.skippedOccurrences).toHaveLength(2);
    expect(shown(result)).toHaveLength(1);

    const theirs = { ...daily, interval: 3, until: ny("2027-06-01T23:59:59") };
    expect(both(pills, { recurrence: theirs }, mine)).toMatchObject({
      startTime: alone.startTime,
      recurrence: { ...theirs, tzid: NEW_YORK },
    });
  });

  it("keeps a repeat changed elsewhere when the move is undone", () => {
    const moved = { ...pills, ...drag(pills, 5) };
    const undo = changedFields(moved, pills);
    const everyOther = both(moved, { recurrence: { ...moved.recurrence!, interval: 2 } }, undo);
    expect(everyOther.recurrence).toEqual({ ...daily, interval: 2, until });
    const longer = ny("2027-06-01T23:59:59");
    expect(both(moved, { recurrence: { ...moved.recurrence!, until: longer } }, undo).recurrence).toEqual({ ...daily, until: longer });
  });
});

describe("startingUnderPointer", () => {
  const HOUR = 3_600_000;
  const winter = { startTime: ny("2027-01-04T07:00"), endTime: ny("2027-01-04T07:30") };
  const day = (series: SeriesFields, date: string) =>
    expand(series, `${date}T00:00`, `${date}T23:59`).map((o) => [local(o.start), o.end && local(o.end)]);
  const dragged = (series: SeriesFields, grabbed: string, change: (s: SeriesFields) => { startTime: string; endTime: string | null }) => {
    const next = startingUnderPointer(series, new Date(ny(grabbed)), change(series));
    return applyTimelineChange(series, { ...next, endTime: next.endTime ?? undefined }, null);
  };

  it("drops an occurrence where it was dragged, though the series gains its zone", () => {
    const next = dragged({ ...winter, recurrence: daily }, "2027-07-05T08:00", (s) => moveEvent(s, HOUR));
    expect(day(next, "2027-07-05")).toEqual([["2027-07-05T09:00", "2027-07-05T09:30"]]);
    expect(day(next, "2027-01-04")).toEqual([["2027-01-04T09:00", "2027-01-04T09:30"]]);
  });

  it("puts right a series that had drifted, though its start stays", () => {
    const next = dragged({ ...winter, recurrence: daily }, "2027-07-05T08:00", (s) => moveEvent(s, -HOUR));
    expect(next.startTime).toBe(winter.startTime);
    expect(day(next, "2027-07-05")).toEqual([["2027-07-05T07:00", "2027-07-05T07:30"]]);
  });

  it("does so when the start crosses a change of clocks and the occurrence doesn't", () => {
    const march = { startTime: ny("2027-03-13T07:00"), endTime: ny("2027-03-13T07:30"), recurrence: { ...daily, tzid: NEW_YORK } };
    const next = dragged(march, "2027-07-05T07:00", (s) => moveEvent(s, 48 * HOUR));
    expect(local(new Date(next.startTime))).toBe("2027-03-15T07:00");
  });

  it("keeps the other edge still when one is dragged", () => {
    const next = dragged({ ...winter, recurrence: daily }, "2027-07-05T08:00", (s) => resizeEvent(s, "start", -HOUR));
    expect(day(next, "2027-07-05")).toEqual([["2027-07-05T07:00", "2027-07-05T08:30"]]);
    const end = resizeEvent(winter, "end", HOUR);
    expect(startingUnderPointer({ ...winter, recurrence: daily }, new Date(ny("2027-07-05T08:00")), end)).toBe(end);
  });

  it("never leads a step back to where it came from", () => {
    // Nudged through the repeated hour, and the skipped one.
    for (const [date, step] of [["2027-11-07", 900_000], ["2027-11-07", -900_000], ["2027-03-14", 900_000], ["2027-03-14", -900_000]] as const) {
      let series: SeriesFields = { ...winter, startTime: ny(`2027-01-04T${step > 0 ? "00:30" : "04:00"}`), endTime: undefined, recurrence: { ...daily, tzid: NEW_YORK } };
      let at = expand(series, `${date}T00:00`, `${date}T23:59`)[0]!.start;
      for (let i = 0; i < 12; i++) {
        const next = startingUnderPointer(series, at, moveEvent(series, step));
        series = applyTimelineChange(series, { startTime: next.startTime }, null);
        const now = expand(series, `${date}T00:00`, `${date}T23:59`)[0]!.start;
        expect(Math.sign(now.getTime() - at.getTime()), `${date} ${step} from ${local(at)}`).toBe(Math.sign(step));
        at = now;
      }
    }
  });

  it("leaves repeats by the hour, month or year alone", () => {
    const next = moveEvent(winter, HOUR);
    for (const freq of ["HOURLY", "MONTHLY"] as const) {
      expect(startingUnderPointer({ ...winter, recurrence: { freq, interval: 1 } }, new Date(ny("2027-07-04T08:00")), next)).toBe(next);
    }
  });
});
