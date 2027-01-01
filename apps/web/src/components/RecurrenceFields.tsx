import { useEffect, useId, useRef, useState } from "react";
import { MAX_EXTRA_TIMES, parseLocalTime, type RecurrenceRule, type Weekday } from "@schedule-app/shared";
import {
  WEEKDAYS_FROM_MONDAY,
  WEEKDAY_NAMES,
  WORKDAYS,
  describeRecurrence,
  followStart,
  hasDays,
  otherZone,
  patternZone,
  repeatPatterns,
  timeOfDayText,
  usesPattern,
  weekdaysOf,
  withExtraTimes,
  withLocalTime,
  withPattern,
  withUnit,
} from "../lib/recurrence.js";
import { repeatedTimes, startClock, withNewDraft, type TimeDraft } from "../lib/timeDrafts.js";

type Unit = RecurrenceRule["freq"];

const UNITS: { value: Unit; label: string }[] = [
  { value: "MINUTELY", label: "Minutes" },
  { value: "HOURLY", label: "Hours" },
  { value: "DAILY", label: "Days" },
  { value: "WEEKLY", label: "Weeks" },
  { value: "MONTHLY", label: "Months" },
  { value: "YEARLY", label: "Years" },
];

/** "Repeat until" is picked as a date; the series runs through the end of
 * that day, local time. */
function untilFromDate(date: string): string | undefined {
  return date ? new Date(`${date}T23:59:59`).toISOString() : undefined;
}

function dateFromUntil(until: string | undefined): string {
  if (!until) return "";
  const d = new Date(until);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The interval as typed. Kept as a draft string so the field can be
 * emptied while typing a new number; clamping on every keystroke made
 * "clear, type 2" produce 12.
 */
function IntervalInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  return (
    <input
      type="number"
      min={1}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const parsed = Math.floor(Number(e.target.value));
        if (parsed >= 1) onChange(parsed);
      }}
      // Leaving the field empty or invalid falls back to the last good value.
      onBlur={() => setDraft(String(value))}
      aria-label="Repeat interval"
    />
  );
}

/** The days of a weekly repeat. At least one stays chosen: `onChange` is
 * never given an empty list, and `onSay` says why nothing changed. */
function WeekdayFields({
  days,
  onChange,
  onSay,
}: {
  days: Weekday[];
  onChange: (days: Weekday[]) => void;
  onSay: (message: string) => void;
}) {
  return (
    <fieldset className="repeat-days">
      <legend>Repeat on</legend>
      {WEEKDAYS_FROM_MONDAY.map((day) => {
        const chosen = days.includes(day);
        const last = chosen && days.length === 1;
        return (
          <label key={day}>
            <input
              type="checkbox"
              checked={chosen}
              // Not natively disabled, which would lose focus.
              aria-disabled={last || undefined}
              aria-label={WEEKDAY_NAMES[day]}
              onChange={() => {
                if (last) onSay("At least one day stays chosen.");
                else onChange(chosen ? days.filter((d) => d !== day) : WEEKDAYS_FROM_MONDAY.filter((d) => d === day || days.includes(d)));
              }}
            />
            {WEEKDAY_NAMES[day].slice(0, 3)}
          </label>
        );
      })}
      <button
        type="button"
        className="header-link"
        onClick={() => {
          onChange(WORKDAYS);
          onSay("Monday to Friday chosen.");
        }}
      >
        Weekdays
      </button>
    </fieldset>
  );
}

const timeText = (time: string) => timeOfDayText(parseLocalTime(time) ?? 0);

/** More times of day to repeat at, a field for each. They stay where they
 * are while they are typed in, in whatever order that puts them. */
function ExtraTimeFields({
  drafts,
  start,
  zone,
  onChange,
}: {
  drafts: TimeDraft[];
  /** The start's time of day, on the clock of `zone`. */
  start: string | null;
  /** Named when it isn't this device's. */
  zone: string | null;
  onChange: (drafts: TimeDraft[]) => void;
}) {
  const noteId = useId();
  const addRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** What gets focus once the list has changed. */
  const focusNext = useRef<{ row: number; what: "input" | "button" } | null>(null);
  const [said, setSaid] = useState("");
  useEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    (listRef.current?.children[next.row]?.querySelector<HTMLElement>(next.what) ?? addRef.current)?.focus();
  }, [drafts]);

  const full = drafts.length >= MAX_EXTRA_TIMES;
  const repeated = repeatedTimes(drafts, start);
  const change = (next: TimeDraft[]) => {
    setSaid("");
    onChange(next);
  };

  return (
    <fieldset className="repeat-times">
      <legend>
        Also at{" "}
        <span className="field-hint">(optional{zone ? `; ${zone} time` : ""})</span>
      </legend>
      {drafts.length > 0 && (
        <ul ref={listRef}>
          {drafts.map((draft, i) => (
            <li key={draft.key}>
              <input
                type="time"
                required
                value={draft.text}
                aria-label={`Extra time ${i + 1}`}
                aria-describedby={repeated.some(({ key }) => key === draft.key) ? noteId : undefined}
                // Chosen seconds would be one more part to fill in.
                onChange={(e) => change(drafts.map((one) => (one === draft ? { ...one, text: e.target.value.slice(0, 5) } : one)))}
              />
              <button
                type="button"
                className="header-link"
                aria-label={`Remove extra time ${i + 1}${draft.text ? `, ${timeText(draft.text)}` : ""}`}
                onClick={() => {
                  // The next one's button, or else the one before.
                  focusNext.current = { row: Math.min(i, drafts.length - 2), what: "button" };
                  change(drafts.filter((one) => one !== draft));
                  setSaid(draft.text ? `${timeText(draft.text)} removed.` : "Removed.");
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        ref={addRef}
        type="button"
        className="header-link"
        // Not natively disabled, which would lose focus.
        aria-disabled={full || undefined}
        onClick={() => {
          const next = withNewDraft(drafts);
          if (!next) {
            setSaid(`At most ${MAX_EXTRA_TIMES} extra times.`);
            return;
          }
          focusNext.current = { row: drafts.length, what: "input" };
          change(next);
        }}
      >
        Add a time
      </button>
      {/* There before it has anything to say, so that it is announced. */}
      <div role="status" id={noteId} className="field-hint">
        {said && <p>{said}</p>}
        {repeated.map(({ key, time, isStart }) => (
          <p key={key}>
            {isStart ? `It already starts at ${timeText(time)}.` : `${timeText(time)} is already in the list.`} It’s saved once.
          </p>
        ))}
      </div>
    </fieldset>
  );
}

interface RecurrenceFieldsProps {
  value: RecurrenceRule | undefined;
  /** The times of day besides the start's. Those in `value` are ignored. */
  times: TimeDraft[];
  /** `followed`: it only moved along with the start. */
  onChange: (value: RecurrenceRule | undefined, times: TimeDraft[], followed?: boolean) => void;
  /** The event's start, which the monthly/yearly choices are derived
   * from ("the third Tuesday"). Null while the start field is unusable. */
  start: Date | null;
  /** Where a weekly repeat will start instead, when `start` isn't on one of
   * its days (see startingOnChosenDay). */
  movedStart?: string;
  hasEnd: boolean;
}

/**
 * The repeat editor, shared by the create form and the edit panel so both
 * offer exactly the same options. A single toggle reveals the interval,
 * unit and optional end date; turning it off clears the rule. Monthly and
 * yearly repeats also choose a pattern derived from the start: the same
 * date, "the third Tuesday", "the last Friday", "the last day". Weekly ones
 * choose their days. By the day or slower, it can have more times of day.
 *
 * Fields this editor doesn't expose (`byDay` on other units, `count`) are
 * carried through untouched, so editing the interval of a rule from another
 * client doesn't silently change its days. Changing the unit does reset
 * them, and the pattern: "the third Tuesday" means nothing weekly.
 *
 * Any edit gives a daily or weekly rule without a time zone this device's,
 * so that it keeps its local time all year (see withLocalTime).
 */
export function RecurrenceFields({ value, times, onChange, start, movedStart, hasEnd }: RecurrenceFieldsProps) {
  const enabled = value !== undefined;
  // Read in the rule's own zone: editing someone else's "first Monday"
  // from another time zone still means their Monday.
  const patterns = value && start ? repeatPatterns(value.freq, start, patternZone(value)) : [];
  const chosen = value ? patterns.find((pattern) => usesPattern(value, pattern)) : undefined;

  // Moving the start keeps the kind of pattern (see followStart). Only a
  // usable start is remembered, so passing through an empty field on the
  // way to a new date still carries the pattern over.
  const latest = useRef({ value, times, onChange, start });
  latest.current = { value, times, onChange, start };
  const previousStart = useRef(start);
  const startMs = start?.getTime() ?? null;
  useEffect(() => {
    const { value: rule, times: kept, onChange: change, start: now } = latest.current;
    if (!now) return;
    const before = previousStart.current;
    previousStart.current = now;
    if (!rule || !before) return;
    const next = followStart(rule, before, now);
    if (next !== rule) change(next, kept, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startMs]);

  // Something to say about the last press on the days.
  const [notice, setNotice] = useState("");
  // Not by the time: in a new event the start follows the clock.
  const startDay = start?.toDateString();
  useEffect(() => setNotice(""), [startDay]);
  /** Any other change here makes the notice old. */
  const change = (rule: RecurrenceRule | undefined) => {
    setNotice("");
    // Hours and minutes count on from the start: no time of day, no others.
    onChange(rule, rule && hasDays(rule.freq) ? times : []);
  };
  // Named on the clock the days are read on.
  const note =
    value && movedStart
      ? `Starts ${new Intl.DateTimeFormat(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
          timeZone: patternZone(value),
        }).format(new Date(movedStart))}, the next chosen day.${hasEnd ? " The end moves with it." : ""}`
      : "";

  /** `rule` was edited here. Its weekdays are still those of the last
   * usable start, which is what previousStart holds. */
  const edit = (rule: RecurrenceRule) => change(withLocalTime(rule, start ?? previousStart.current));

  const startNow = start ?? previousStart.current;
  // Days without a zone are in UTC; show the local ones they stand for.
  // Not for the rare older rule that can't have any (see withExtraTimes).
  const canHaveTimes = value && (times.length > 0 || withExtraTimes(value, startNow ?? new Date(), ["00:00"]) !== null);
  const weekly = value?.freq === "WEEKLY" ? (startNow ? withLocalTime(value, startNow) : value) : null;

  return (
    <div className="recurrence-fields">
      <button
        type="button"
        className="repeat-toggle"
        aria-expanded={enabled}
        onClick={() => (enabled ? change(undefined) : edit({ freq: "DAILY", interval: 1 }))}
      >
        {enabled ? "Repeating ▾" : "Repeat ▸"}
      </button>

      {value && (
        <div className="event-form-row repeat-panel">
          <label className="inline-label">
            Every
            <IntervalInput value={value.interval} onChange={(interval) => edit({ ...value, interval })} />
          </label>
          <label className="inline-label">
            Unit
            <select
              value={value.freq}
              onChange={(e) => change(withUnit(value, e.target.value as Unit, start ?? previousStart.current))}
              aria-label="Repeat unit"
            >
              {UNITS.map((unit) => (
                <option key={unit.value} value={unit.value}>
                  {unit.label}
                </option>
              ))}
            </select>
          </label>
          {patterns.length > 0 && (
            <label className="inline-label repeat-on">
              On
              <select
                value={chosen?.key ?? "current"}
                onChange={(e) => {
                  const pattern = patterns.find((p) => p.key === e.target.value);
                  if (pattern) change(withPattern(value, pattern.fields));
                }}
                aria-label="Repeat on"
              >
                {/* A rule from elsewhere (another client, or an older
                    start) that matches no offered pattern stays as it is
                    until another is picked. */}
                {!chosen && <option value="current">{describeRecurrence(value)}</option>}
                {patterns.map((pattern) => (
                  <option key={pattern.key} value={pattern.key}>
                    {pattern.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {weekly && (
            <WeekdayFields
              days={weekdaysOf(weekly, startNow)}
              onChange={(byDay) => edit({ ...weekly, byDay })}
              onSay={setNotice}
            />
          )}
          {canHaveTimes && (
            <ExtraTimeFields
              drafts={times}
              start={startNow && startClock(value, startNow)}
              zone={otherZone(value)}
              onChange={(next) => onChange(value, next)}
            />
          )}
          <label className="inline-label">
            Until <span className="field-hint">(optional)</span>
            <input
              type="date"
              value={dateFromUntil(value.until)}
              onChange={(e) => edit({ ...value, until: untilFromDate(e.target.value) })}
              aria-label="Repeat until"
            />
          </label>
        </div>
      )}
      {/* There before it has anything to say, so that it is announced. */}
      {value && (
        <div role="status" className="field-hint">
          {weekly && notice && <p>{notice}</p>}
          {note && <p>{note}</p>}
        </div>
      )}
    </div>
  );
}
