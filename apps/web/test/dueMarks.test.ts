import { describe, expect, it } from "vitest";
import { dueMarks } from "../src/lib/dueMarks.js";
import type { TimelineItem } from "../src/lib/deadline.js";
import { expandOccurrences } from "../src/lib/recurrence.js";

const at = (text: string) => new Date(text);
const tzid = Intl.DateTimeFormat().resolvedOptions().timeZone;
const HOUR = 3_600_000;
const item = (start: string, more: Partial<TimelineItem>): TimelineItem =>
  ({ id: "e", title: "Plants", canEdit: true, startTime: at(start).toISOString(), ...more }) as TimelineItem;
const weekly = (dueAfter: TimelineItem["dueAfter"], more: Partial<TimelineItem> = {}) =>
  item("2027-03-01T09:00", { recurrence: { freq: "WEEKLY", interval: 1, tzid }, dueAfter, ...more });

function marks(event: TimelineItem, from: string, to: string, { done = [] as string[], gap = HOUR } = {}) {
  const gone = new Set(done.map((text) => at(text).getTime()));
  const isDone = (_: unknown, start?: Date) => gone.has((start ?? at("2000-01-01T00:00")).getTime());
  return dueMarks(event, expandOccurrences(event, at(from), at(to)), at(from), at(to), gap, isDone).map(
    ({ occurrence, due }) => [occurrence.start, due].map((d) => `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${d.getMinutes()}`).join(" > ")
  );
}

describe("due marks", () => {
  it("are at the deadline of each occurrence, also when it is after the view", () => {
    expect(marks(weekly({ days: 2, time: "17:00" }), "2027-03-07T00:00", "2027-03-16T00:00")).toEqual(["3/8 9:0 > 3/10 17:0", "3/15 9:0 > 3/17 17:0"]);
  });

  it("are there when the start isn't in view, however long ago it was", () => {
    expect(marks(weekly({ days: 2, time: "17:00" }), "2027-03-10T00:00", "2027-03-11T00:00")).toEqual(["3/8 9:0 > 3/10 17:0"]);
    expect(marks(weekly({ days: 2 }), "2027-03-10T12:00", "2027-03-11T00:00")).toEqual(["3/8 9:0 > 3/10 23:59"]);
    // More occurrences before it than are expanded at once.
    const daily = item("2020-01-01T09:00", { recurrence: { freq: "DAILY", interval: 1, tzid, extraTimes: ["12:00", "18:00"] }, dueAfter: { days: 300, time: "10:00" } });
    expect(marks(daily, "2027-03-10T09:30", "2027-03-10T11:00")).toHaveLength(3);
    const byHour = item("2027-03-01T09:00", { recurrence: { freq: "HOURLY", interval: 1 }, dueAfter: { minutes: 90 } });
    expect(marks(byHour, "2027-03-10T09:10", "2027-03-10T09:50")).toEqual(["3/10 8:0 > 3/10 9:30"]);
    expect(marks(item("2027-03-01T09:00", { deadline: "2027-03-10" }), "2027-03-10T12:00", "2027-03-11T00:00")).toEqual(["3/1 9:0 > 3/10 23:59"]);
  });

  it("are gone once it is done, skipped, or the deadline isn't in view", () => {
    const plants = weekly({ days: 2 });
    expect(marks(plants, "2027-03-10T00:00", "2027-03-11T00:00", { done: ["2027-03-08T09:00"] })).toEqual([]);
    expect(marks({ ...plants, skippedOccurrences: [at("2027-03-08T09:00").toISOString()] }, "2027-03-10T00:00", "2027-03-11T00:00")).toEqual([]);
    expect(marks(plants, "2027-03-12T00:00", "2027-03-13T00:00")).toEqual([]);
    expect(marks(weekly(undefined), "2027-03-07T00:00", "2027-03-16T00:00")).toEqual([]);
  });

  it("aren't drawn where they would be a smear", () => {
    expect(marks(weekly({ days: 2 }), "2027-03-01T00:00", "2027-12-01T00:00", { gap: 8 * 24 * HOUR })).toEqual([]);
  });

  it("go along with an occurrence that is moved", () => {
    const moved = [{ occurrence: at("2027-03-08T09:00").toISOString(), startTime: at("2027-03-09T09:00").toISOString() }];
    expect(marks(weekly({ days: 2, time: "17:00" }, { occurrenceOverrides: moved }), "2027-03-10T00:00", "2027-03-12T00:00")).toEqual(["3/9 9:0 > 3/11 17:0"]);
  });
});
