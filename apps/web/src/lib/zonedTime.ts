import type {} from "./temporal.js";

/**
 * Wall-clock conversions for one IANA time zone.
 *
 * rrule computes in UTC. To evaluate a rule in a zone, its inputs are
 * converted to "floating" times -- Dates whose UTC fields hold the zone's
 * wall-clock reading -- and its outputs are converted back. That is what
 * makes "the first Monday at 09:00" mean Monday 09:00 *there*, including
 * across daylight-saving changes.
 */

/** The furthest a Date can be from 1970, either way. */
const DATE_LIMIT = 8.64e15;

/** The wall-clock reading in `timeZone` at `instant`, as a Date whose UTC
 * fields hold it. Within what a Date can hold: in its first and last hours
 * the reading may be outside. */
export function wallClockAsUtc(instant: Date, timeZone: string): Date {
  const ms = instant.getTime();
  if (Number.isNaN(ms)) return new Date(NaN);
  const { offsetNanoseconds } = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone);
  return new Date(Math.min(Math.max(ms + offsetNanoseconds / 1e6, -DATE_LIMIT), DATE_LIMIT));
}

/**
 * The instant at which `timeZone`'s clock reads `wall` (a floating time,
 * see wallClockAsUtc). A reading that happens twice, when clocks go back,
 * resolves to the earlier one. A reading that never happens, when clocks
 * go forward, is moved forward by the size of the gap (02:30 on the night
 * clocks jump from 02:00 to 03:00 becomes 03:30), as iCalendar specifies.
 */
export function instantFromWallClock(wall: Date, timeZone: string): Date {
  const ms = wall.getTime();
  if (Number.isNaN(ms)) return new Date(NaN);
  const reading = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO("UTC").toPlainDateTime();
  return new Date(reading.toZonedDateTime(timeZone, { disambiguation: "compatible" }).epochMilliseconds);
}

/** instantFromWallClock for many readings in one zone. */
export function wallClockConverter(timeZone: string): (wall: Date) => Date {
  return (wall) => instantFromWallClock(wall, timeZone);
}
