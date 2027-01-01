import { expect, it } from "vitest";
import type { RecurrenceRule } from "@schedule-app/shared";
import { occurrenceKey } from "../src/lib/occurrenceKeys.js";
import { changeId } from "../src/lib/stateFile.js";
import { expandOccurrences } from "../src/lib/recurrence.js";
import { applyChanges, emptyFile, fileSize, fold, MAX_FILE_BYTES, MAX_LISTED, stateIn, type Change } from "../src/lib/stateFile.js";

const DAY = 86_400_000;
const START = Date.UTC(2027, 0, 1, 7);

/** The file after checking off all occurrences of one item for `days`, saved
 * every `step` days. */
function after(days: number, recurrence: RecurrenceRule, step = 40) {
  const event = { startTime: new Date(START).toISOString(), recurrence };
  const file = emptyFile();
  let n = 0;
  for (let from = 0; from < days; from += step) {
    // expandOccurrences returns at most 500.
    const some = expandOccurrences(event, new Date(START + from * DAY), new Date(START + Math.min(days, from + step) * DAY - 1));
    const changes = some.map(({ recurrenceId }): Change => ({
      id: changeId("phone123", { time: recurrenceId.getTime(), count: 0 }, n++ % 65_536),
      item: "00000000-0000-4000-a000-000000000001",
      occurrence: occurrenceKey(event, recurrenceId),
      person: "me",
      by: "me",
      state: "done",
      time: recurrenceId.getTime(),
      count: 0,
      device: "phone123",
    }));
    file.clock = changes.at(-1)!.time;
    applyChanges(file, changes);
    fold(file);
  }
  const done = (day: number) =>
    expandOccurrences(event, new Date(START + day * DAY), new Date(START + (day + 1) * DAY - 1)).map(
      ({ recurrenceId }) => stateIn(file, "00000000-0000-4000-a000-000000000001", occurrenceKey(event, recurrenceId))
    );
  const size = fileSize(file);
  // Without the last 30 days, which are kept with their times.
  file.clock += 31 * DAY;
  fold(file);
  return { size, history: fileSize(file), file, done };
}
const daily = (extraTimes?: string[]): RecurrenceRule => ({ freq: "DAILY", interval: 1, tzid: "UTC", extraTimes });

it("ten years of an item fit in one file, also at 12 times a day", () => {
  const once = after(3650, daily());
  const twelve = after(3650, daily(Array.from({ length: 11 }, (_, i) => `${String(i + 8).padStart(2, "0")}:00`)));
  if (process.env.SIZES) console.log({ once: [once.size, once.history], twelve: [twelve.size, twelve.history] });
  // A year is 46 bytes, or 64 as text, for each time of day.
  expect(once.history).toBeLessThan(10 * 75 + 250);
  expect(twelve.history).toBeLessThan(12 * (10 * 75 + 90) + 150);
  expect(twelve.size).toBeLessThan(MAX_FILE_BYTES);
  for (const day of [0, 1500, 3640]) {
    expect(once.done(day)).toEqual(["done"]);
    expect(twelve.done(day)).toEqual(Array(12).fill("done"));
  }
});

it("a repeat by the hour keeps the latest ones, in a list", () => {
  const { file, history, done } = after(60, { freq: "HOURLY", interval: 1 }, 15);
  expect([...file.rows.values()].map((row) => row.times.size)).toEqual([MAX_LISTED]);
  expect(history).toBeLessThan(2_500);
  expect(done(59)).toEqual(Array(24).fill("done"));
  expect(done(3)).toEqual(Array(24).fill("none"));
});
