import { describe, it, expect } from "vitest";
import { instantFromWallClock, wallClockAsUtc, wallClockConverter } from "../src/lib/zonedTime.js";

describe("wallClockAsUtc / instantFromWallClock", () => {
  it("reads the wall clock in a zone", () => {
    // 22:00 UTC on Sunday is 09:00 on Monday in Sydney (UTC+11 in summer).
    expect(wallClockAsUtc(new Date("2026-01-04T22:00:00Z"), "Australia/Sydney").toISOString()).toBe(
      "2026-01-05T09:00:00.000Z"
    );
  });

  it("round-trips ordinary times", () => {
    const instant = new Date("2026-07-14T13:45:30.250Z");
    for (const tz of ["America/New_York", "Asia/Kolkata", "Pacific/Chatham", "UTC"]) {
      expect(instantFromWallClock(wallClockAsUtc(instant, tz), tz).toISOString()).toBe(instant.toISOString());
    }
  });

  it("follows daylight-saving changes", () => {
    // 09:00 in New York is 14:00 UTC in winter and 13:00 UTC in summer.
    expect(instantFromWallClock(new Date("2026-01-05T09:00:00Z"), "America/New_York").toISOString()).toBe(
      "2026-01-05T14:00:00.000Z"
    );
    expect(instantFromWallClock(new Date("2026-07-06T09:00:00Z"), "America/New_York").toISOString()).toBe(
      "2026-07-06T13:00:00.000Z"
    );
  });

  it("moves a reading inside a spring-forward gap past the gap", () => {
    // New York skips 02:00-03:00 on 2026-03-08; 02:30 becomes 03:30 EDT.
    expect(instantFromWallClock(new Date("2026-03-08T02:30:00Z"), "America/New_York").toISOString()).toBe(
      "2026-03-08T07:30:00.000Z"
    );
  });

  it("resolves a reading that happens twice to the earlier one", () => {
    // 01:30 happens twice on 2026-11-01 in New York: EDT first (05:30 UTC).
    expect(instantFromWallClock(new Date("2026-11-01T01:30:00Z"), "America/New_York").toISOString()).toBe(
      "2026-11-01T05:30:00.000Z"
    );
  });
});

describe("fixed results around clock changes", () => {
  it.each([
    // Zones more than 12 hours from UTC, on the night clocks change.
    ["Pacific/Auckland", "2027-09-26T02:00", "2027-09-25T14:00:00.000Z", "skipped, so 03:00"],
    ["Pacific/Auckland", "2027-09-26T01:59", "2027-09-25T13:59:00.000Z", "just before the skip"],
    ["Pacific/Auckland", "2027-09-26T03:00", "2027-09-25T14:00:00.000Z", "just after the skip"],
    ["Pacific/Auckland", "2027-04-04T02:30", "2027-04-03T13:30:00.000Z", "twice, so the earlier"],
    ["Pacific/Chatham", "2027-09-26T03:00", "2027-09-25T14:15:00.000Z", "skipped, so 04:00"],
    ["Antarctica/McMurdo", "2027-09-26T02:00", "2027-09-25T14:00:00.000Z", "as Auckland"],
    ["America/New_York", "2027-03-14T02:30", "2027-03-14T07:30:00.000Z", "skipped, so 03:30"],
    ["America/New_York", "2027-11-07T01:30", "2027-11-07T05:30:00.000Z", "twice, so the earlier"],
    ["America/New_York", "2027-11-07T02:00", "2027-11-07T07:00:00.000Z", "just after the repeat"],
    // Part-hour offsets, and a change of half an hour.
    ["Asia/Kathmandu", "2027-06-01T09:00", "2027-06-01T03:15:00.000Z", "UTC+5:45"],
    ["Australia/Lord_Howe", "2027-10-03T02:15", "2027-10-02T15:45:00.000Z", "skipped, so 02:45"],
  ])("%s %s is %s (%s)", (timeZone, wall, instant) => {
    const reading = new Date(`${wall}:00Z`);
    expect(instantFromWallClock(reading, timeZone).toISOString()).toBe(instant);
    expect(wallClockConverter(timeZone)(reading).toISOString()).toBe(instant);
  });

  it("stays within what a Date can hold", () => {
    for (const limit of [8.64e15, -8.64e15]) {
      for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) {
        const reading = wallClockAsUtc(new Date(limit), zone).getTime();
        expect(Math.abs(reading - limit), zone).toBeLessThan(86_400_000);
      }
    }
  });

  it("passes an invalid date through", () => {
    const invalid = new Date(NaN);
    expect(instantFromWallClock(invalid, "UTC").getTime()).toBeNaN();
    expect(wallClockAsUtc(invalid, "UTC").getTime()).toBeNaN();
  });
});
