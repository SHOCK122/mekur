import { describe, expect, it } from "vitest";
import type { EventContent } from "@schedule-app/shared";
import { ChangedElsewhereError, mergeChanges } from "../src/lib/mergeChanges.js";
import { applyTimelineChange, changedFields } from "../src/lib/timelineInteraction.js";
import { exceptionsFollowingStart, withOverride, withSkippedOccurrence, withoutSkippedOccurrence } from "../src/lib/recurrence.js";

const day = (d: number, h = 9) => `2026-08-0${d}T${String(h).padStart(2, "0")}:00:00.000Z`;
const dentist: EventContent = { title: "Dentist", startTime: day(1), endTime: day(1, 10) };
const standup: EventContent = { ...dentist, title: "Standup", recurrence: { freq: "DAILY", interval: 1 } };

/** The event after both devices saved, the one with `mine` last. */
const both = (base: EventContent, theirs: Partial<EventContent>, mine: Partial<EventContent>): EventContent => {
  const latest = { ...base, ...theirs };
  return { ...latest, ...mergeChanges(base, mine, latest) };
};
const drag = (base: EventContent, startTime: string, endTime: string) =>
  changedFields(base, applyTimelineChange(base, { startTime, endTime }, null));

describe("mergeChanges", () => {
  it("changes nothing about a save when no other device did", () => {
    const base = { ...standup, skippedOccurrences: [day(3)] };
    const mine = drag(base, day(1, 11), day(1, 12));
    expect(mergeChanges(base, mine, base)).toEqual(mine);
  });

  it("keeps fields only the other device changed", () => {
    expect(both(dentist, { title: "Dentist, Elm Street", important: true }, { startTime: day(1, 8) })).toEqual({
      title: "Dentist, Elm Street", important: true, startTime: day(1, 8), endTime: day(1, 10),
    });
    expect(both(dentist, { endTime: undefined }, { important: true }).endTime).toBeUndefined();
  });

  describe("one device changes the start, the other the end", () => {
    // 9:00 to 10:00 on the 4th.
    const base = { ...dentist, startTime: day(4), endTime: day(4, 10) };
    const moment = { ...dentist, startTime: day(4), endTime: undefined };
    const times = ({ startTime, endTime }: EventContent) => [startTime, endTime];

    it("moves an end changed here along with an event moved elsewhere", () => {
      for (const d of [3, 5]) {
        const moved = { startTime: day(d), endTime: day(d, 10) };
        expect(times(both(base, moved, { endTime: day(4, 11) }))).toEqual([day(d), day(d, 11)]);
        expect(times(both(moment, { startTime: day(d) }, { endTime: day(4, 11) }))).toEqual([day(d), day(d, 11)]);
        expect(times(both(base, moved, { endTime: undefined }))).toEqual([day(d), undefined]);
      }
    });

    it("moves an end given elsewhere along with a moment moved here", () => {
      expect(times(both(moment, { endTime: day(4, 10) }, { startTime: day(3) }))).toEqual([day(3), day(3, 10)]);
    });

    it("keeps both when only one edge was changed on each", () => {
      expect(times(both(base, { startTime: day(4, 8) }, { endTime: day(4, 11) }))).toEqual([day(4, 8), day(4, 11)]);
      expect(times(both(base, { endTime: day(4, 11) }, { startTime: day(4, 8) }))).toEqual([day(4, 8), day(4, 11)]);
    });

    it("refuses when it can't tell how long the event should last", () => {
      // Moved there, while its start was changed here.
      const moved = { startTime: day(5), endTime: day(5, 10) };
      expect(() => both(base, moved, { startTime: day(4, 8) })).toThrow(ChangedElsewhereError);
      // Moved and made longer there, while its end was changed here.
      expect(() => both(base, { startTime: day(3), endTime: day(3, 15) }, { endTime: day(4, 11) })).toThrow(ChangedElsewhereError);
    });

    it("refuses a move made on both, unless to the same time", () => {
      const mine = { startTime: day(5), endTime: day(5, 10) };
      expect(() => both(base, { startTime: day(3), endTime: day(3, 10) }, mine)).toThrow(/the start/);
      expect(both(base, mine, mine)).toMatchObject(mine);
    });

    it("moves an end changed elsewhere along with an event moved here", () => {
      const mine = { startTime: day(5), endTime: day(5, 10) };
      expect(times(both(base, { endTime: day(4, 12) }, mine))).toEqual([day(5), day(5, 12)]);
      expect(times(both(base, { endTime: undefined }, mine))).toEqual([day(5), undefined]);
      // Moved and made longer here: two different ends.
      expect(() => both(base, { endTime: day(4, 12) }, { startTime: day(5), endTime: day(5, 11) })).toThrow(/the end/);
      expect(() => both(base, { endTime: day(4, 12) }, { endTime: day(4, 11) })).toThrow(/the end/);
      expect(both(base, { endTime: day(4, 12) }, { endTime: day(4, 12) }).endTime).toBe(day(4, 12));
    });
  });

  it("keeps skips made on both devices, and restores only the one restored here", () => {
    const base = { ...standup, skippedOccurrences: [day(2), day(3)] };
    const skip = { skippedOccurrences: withSkippedOccurrence(base.skippedOccurrences, new Date(day(4))) };
    const theirs = { skippedOccurrences: withSkippedOccurrence(base.skippedOccurrences, new Date(day(5))) };
    expect(both(base, theirs, skip).skippedOccurrences).toEqual([day(2), day(3), day(5), day(4)]);
    const restore = { skippedOccurrences: withoutSkippedOccurrence(base.skippedOccurrences, new Date(day(2))) };
    expect(both(base, theirs, restore).skippedOccurrences).toEqual([day(3), day(5)]);
    expect(both(base, { skippedOccurrences: [day(3)] }, skip).skippedOccurrences).toEqual([day(3), day(4)]);
  });

  it("keeps occurrences moved on both devices, but refuses two moves of the same one", () => {
    const move = (d: number, h: number) => ({
      occurrenceOverrides: withOverride(undefined, new Date(day(d)), { startTime: day(d, h) }),
    });
    expect(both(standup, move(2, 14), move(3, 15)).occurrenceOverrides).toEqual([
      { occurrence: day(2), startTime: day(2, 14) },
      { occurrence: day(3), startTime: day(3, 15) },
    ]);
    expect(() => both(standup, move(2, 14), move(2, 15))).toThrow(/changed the moved dates of this event too/);
    expect(both(standup, move(2, 14), move(2, 14)).occurrenceOverrides).toEqual([{ occurrence: day(2), startTime: day(2, 14) }]);
    // Put back here, moved again there.
    const moved = { ...standup, ...move(2, 14) };
    expect(() => both(moved, move(2, 15), { occurrenceOverrides: [] })).toThrow(ChangedElsewhereError);
  });

  it("takes along an occurrence skipped elsewhere when the series moves here", () => {
    const base = { ...standup, skippedOccurrences: [day(3)] };
    const result = both(base, { skippedOccurrences: [day(3), day(5)] }, drag(base, day(1, 11), day(1, 12)));
    expect(result.skippedOccurrences).toEqual([day(3, 11), day(5, 11)]);
  });

  it("keeps a repeat changed elsewhere when the start moves here", () => {
    // Monthly on the first Saturday; dragged a day later it becomes the
    // first Sunday. Meanwhile the other device made it end.
    const monthly: EventContent = {
      ...dentist,
      recurrence: { freq: "MONTHLY", interval: 1, byDay: ["SA"], bySetPos: [1], tzid: "UTC" },
    };
    const until = "2027-01-01T00:00:00.000Z";
    const mine = drag(monthly, day(2), day(2, 10));
    expect(mine.recurrence).toMatchObject({ byDay: ["SU"] });
    const result = both(monthly, { recurrence: { ...monthly.recurrence!, until } }, mine);
    expect(result.recurrence).toEqual({ ...mine.recurrence, until });
    expect(both(monthly, { recurrence: undefined }, mine).recurrence).toBeUndefined();
    expect(both(monthly, { recurrence: { freq: "WEEKLY", interval: 1 } }, mine).recurrence).toMatchObject({ freq: "WEEKLY", interval: 1 });
  });

  it("uses a repeat chosen here together with a new start", () => {
    const recurrence = { freq: "WEEKLY" as const, interval: 2 };
    const mine = { startTime: day(2), endTime: day(2, 10), recurrence, ...exceptionsFollowingStart(standup, day(2), recurrence) };
    expect(both(standup, { title: "Daily" }, mine).recurrence).toEqual(recurrence);
    expect(() => both(standup, { recurrence: { freq: "DAILY", interval: 3 } }, mine)).toThrow(/the repeat/);
    expect(both(standup, { recurrence }, { recurrence }).recurrence).toEqual(recurrence);
  });

  it("refuses a field changed on both devices, and says which", () => {
    const cases: [Partial<EventContent>, Partial<EventContent>, RegExp][] = [
      [{ title: "A" }, { title: "B" }, /the title/],
      [{ location: "A" }, { location: undefined }, /the location/],
      [{ rank: "a1" }, { rank: "b1" }, /place in the order/],
      [{ continuous: true }, { continuous: undefined, title: "B" }, /Continuous/],
      [{ later: 1 } as never, { later: 2 } as never, /changed the same part of this event too/],
    ];
    const base = { ...dentist, location: "Here", rank: "V", continuous: false };
    for (const [theirs, mine, message] of cases) {
      expect(() => both(base, theirs, mine)).toThrow(message);
      expect(both(base, theirs, theirs)).toMatchObject(theirs);
    }
  });

  it("refuses a deadline changed on both devices, and one next to a repeat", () => {
    const paper = { ...dentist, deadline: "2026-08-07" };
    for (const base of [paper, { title: "Paper", deadline: "2026-08-07" }]) {
      expect(() => both(base, { deadline: "2026-08-08" }, { deadline: undefined })).toThrow("the deadline of this event");
      expect(both(base, { title: "Essay" }, { deadline: "2026-08-08" })).toEqual({ ...base, title: "Essay", deadline: "2026-08-08" });
    }
    const { recurrence } = standup;
    expect(() => both(dentist, { recurrence }, { deadline: "2026-08-08" })).toThrow(ChangedElsewhereError);
    expect(() => both(dentist, { deadline: "2026-08-08" }, { recurrence })).toThrow(ChangedElsewhereError);
  });

  it("refuses what no longer makes sense", () => {
    // The end set here is before the start set there.
    expect(() => both(dentist, { startTime: "2026-08-01T09:50:00.000Z" }, { endTime: "2026-08-01T09:30:00.000Z" })).toThrow(ChangedElsewhereError);
    // The repeat was made to end there, before the start set here.
    const ends = { recurrence: { ...standup.recurrence!, until: day(3, 23) } };
    const later = { startTime: day(5), endTime: day(5, 10) };
    expect(() => both(standup, ends, later)).toThrow(ChangedElsewhereError);
    expect(() => both(standup, later, ends)).toThrow(ChangedElsewhereError);
    // The occurrence skipped or moved here is at another time now, or gone.
    const skip = { skippedOccurrences: [day(4)] };
    const move = { occurrenceOverrides: [{ occurrence: day(4), startTime: day(4, 15) }] };
    for (const mine of [skip, move]) {
      expect(() => both(standup, { startTime: day(1, 8) }, mine)).toThrow(ChangedElsewhereError);
      expect(() => both(standup, { recurrence: undefined }, mine)).toThrow(ChangedElsewhereError);
      expect(both(standup, { recurrence: { freq: "DAILY", interval: 3 } }, mine)).toMatchObject(mine);
    }
  });

  it("refuses skips on both devices that leave no occurrence", () => {
    const two = { ...standup, recurrence: { ...standup.recurrence!, until: day(2, 23) } };
    const skip = (d: number) => ({ skippedOccurrences: [day(d)] });
    expect(both(two, {}, skip(1)).skippedOccurrences).toEqual([day(1)]);
    expect(() => both(two, skip(2), skip(1))).toThrow(ChangedElsewhereError);
  });

  it("keeps a repeat changed elsewhere when the series is dragged past its end here", () => {
    const two = { ...standup, recurrence: { ...standup.recurrence!, until: day(2, 23) } };
    const mine = drag(two, day(5), day(5, 10));
    expect(mine.recurrence!.until).not.toBe(day(2, 23));
    const longer = { freq: "DAILY" as const, interval: 2, until: day(9, 23) };
    expect(both(two, { recurrence: longer }, mine)).toMatchObject({ startTime: day(5), recurrence: longer });
  });
});

describe("mergeChanges without a start", () => {
  const goal: EventContent = { title: "Learn Spanish" };
  const removed = { startTime: undefined, endTime: undefined, recurrence: undefined };
  const refused = (base: EventContent, theirs: Partial<EventContent>, mine: Partial<EventContent>) =>
    expect(() => both(base, theirs, mine), JSON.stringify([theirs, mine])).toThrow(ChangedElsewhereError);

  it("keeps what each device changed about a goal", () => {
    expect(both(goal, { important: true }, { title: "Spanish" })).toEqual({ title: "Spanish", important: true });
    expect(both(goal, { important: true }, { startTime: day(1), endTime: day(1, 10) })).toMatchObject({
      important: true, startTime: day(1), endTime: day(1, 10),
    });
    refused(goal, { title: "French" }, { title: "Spanish" });
  });

  it("removes a start with everything that needs one", () => {
    const { startTime, endTime, recurrence, title } = both(standup, { title: "Daily" }, removed);
    expect([title, startTime, endTime, recurrence]).toEqual(["Daily", undefined, undefined, undefined]);
    // Something stored that this device never sent along.
    expect(both({ ...dentist, continuous: false }, {}, { startTime: undefined })).toEqual({ title: "Dentist" });
  });

  it("refuses to remove a start when another device changed what would go with it", () => {
    refused(standup, { startTime: day(2) }, removed);
    refused(standup, { endTime: day(1, 11) }, removed);
    refused(standup, { skippedOccurrences: [day(3)] }, removed);
    refused(dentist, { recurrence: { freq: "DAILY", interval: 1 } }, { startTime: undefined, endTime: undefined });
  });

  it("refuses a change that needs a start another device removed", () => {
    refused(standup, removed, { startTime: day(2), endTime: day(2, 10) });
    refused(standup, removed, { endTime: day(1, 11) });
    refused(standup, removed, { skippedOccurrences: [day(3)] });
    refused(standup, removed, { occurrenceOverrides: [{ occurrence: day(3), startTime: day(3, 11) }] });
    expect(both(standup, removed, { title: "Daily" }).title).toBe("Daily");
  });

  it("merges starts given on both devices only when they are the same", () => {
    refused(goal, { startTime: day(1) }, { startTime: day(2) });
    expect(both(goal, { startTime: day(1), endTime: day(1, 10) }, { startTime: day(1) }).endTime).toBe(day(1, 10));
    refused(goal, { startTime: day(1), endTime: day(1, 10) }, { startTime: day(1), endTime: day(1, 11) });
    // Fine apart, but not together.
    refused(
      goal,
      { startTime: day(3), recurrence: { freq: "DAILY", interval: 1, until: day(2) } },
      { startTime: day(3), important: true }
    );
  });
});
