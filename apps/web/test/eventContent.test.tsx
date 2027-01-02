import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { START_FIELDS, type EventContent } from "@schedule-app/shared";
import { readEventContent, storedContent } from "../src/lib/eventContent.js";
import { saveSession } from "../src/lib/session.js";
import { loadEventCache, saveEventCache } from "../src/lib/eventCache.js";
import { expandOccurrences } from "../src/lib/recurrence.js";
import { rankAtEnd } from "../src/lib/fractionalRank.js";
import { applyTimelineChange } from "../src/lib/timelineInteraction.js";
import { LAYOUT_KEY } from "../src/lib/timelineLayout.js";
import { Timeline } from "../src/components/Timeline.js";
import { EventEditPanel } from "../src/components/EventEditPanel.js";
import { ShareEvent } from "../src/components/ShareEvent.js";
import { testSession } from "./testSession.js";

const now = Date.now();
const iso = (offset: number) => new Date(now + offset).toISOString();
const HOUR = 3_600_000;
const VALUES: unknown[] = [
  null, true, 7, -1, 1e300, "", "text", "999999-99-99", "+275760-09-13T00:00:00.000Z", "zz0", "ZZ",
  [], [null], ["text"], [{}], [[1]], {}, { a: { b: 1 } }, { toString: 1 },
];

/** The day of the month on which the item starts, where its rule counts days.
 * Without it, most variants would have no occurrence in view on most days. */
const startDay = Number(new Intl.DateTimeFormat("en", { day: "numeric", timeZone: "Europe/Paris" }).format(now - HOUR));

/** Every field set, all of it valid. */
const full = {
  title: "Team meeting",
  description: "Weekly",
  location: "Room 1",
  startTime: iso(-HOUR),
  endTime: iso(HOUR),
  continuous: false,
  important: true,
  rank: "V",
  recurrence: { freq: "MONTHLY", interval: 1, byMonthDay: [startDay], tzid: "Europe/Paris", until: iso(9000 * HOUR) },
  skippedOccurrences: [iso(500 * HOUR)],
  occurrenceOverrides: [{ occurrence: iso(-HOUR), startTime: iso(0), endTime: iso(HOUR) }],
  later: { kept: true },
};

/** `full` with each field, and each part of the nested ones, replaced by
 * each value in turn. */
function* variants(): Generator<[string, Record<string, unknown>]> {
  for (const value of VALUES) {
    const label = JSON.stringify(value);
    for (const field of Object.keys(full)) yield [`${field} = ${label}`, { ...full, [field]: value }];
    for (const part of ["freq", "interval", "count", "until", "byDay", "byMonthDay", "byMonth", "bySetPos", "tzid"]) {
      for (const freq of ["DAILY", "MONTHLY"]) {
        const recurrence = { freq, interval: 1, [part]: value };
        yield [`${freq} ${part} = ${label}`, { ...full, recurrence }];
      }
    }
    for (const part of ["occurrence", "startTime", "endTime"]) {
      const move = { ...full.occurrenceOverrides[0], [part]: value };
      yield [`move ${part} = ${label}`, { ...full, occurrenceOverrides: [move, ...full.occurrenceOverrides] }];
    }
  }
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("readEventContent", () => {
  it("leaves usable content exactly as it is", () => {
    expect(readEventContent(full)).toEqual(full);
    const old = { title: "a".repeat(5000), startTime: "2026-09-01T09:00Z", endTime: null, priority: 3 };
    const read = readEventContent(old)!;
    expect(read.title).toHaveLength(5000);
    expect(storedContent(read)).toEqual(old);
  });

  it("reads every variant without losing what is stored", () => {
    for (const [label, raw] of variants()) {
      const read = readEventContent(raw);
      if (!read) {
        expect(label).toMatch(/^startTime/);
        continue;
      }
      expect(storedContent(read), label).toEqual(raw);
      expect((read as { later?: unknown }).later, label).toEqual(raw.later);
    }
    for (const value of VALUES) expect(readEventContent(value)).toBeNull();
  });

  it("saves changed fields, and restores only the others", () => {
    const raw = { ...full, recurrence: { freq: "SOMETIMES" }, title: 5 };
    const read = readEventContent(raw)!;
    expect(read.recurrence).toBeUndefined();
    expect(storedContent(read, { title: "New", recurrence: undefined })).toEqual({ ...raw, title: "New" });
    const recurrence: EventContent["recurrence"] = { freq: "DAILY", interval: 2 };
    expect(storedContent(read, { recurrence })).toEqual({ ...raw, recurrence });
  });

  it("caches content as it is stored", () => {
    for (const [label, raw] of variants()) {
      const read = readEventContent(raw);
      if (!read) continue;
      saveSession({ ...testSession(), userId: "u1" });
      saveEventCache("u1", [{ ...read, id: "e1", canEdit: true }]);
      const cached = loadEventCache("u1")!;
      expect(cached, label).toHaveLength(1);
      expect(storedContent(cached[0]!), label).toMatchObject(JSON.parse(JSON.stringify(raw)));
    }
    for (const value of VALUES) {
      localStorage.setItem("schedule-app:event-cache:u1", JSON.stringify([value]));
      expect(loadEventCache("u1")).toEqual([]);
    }
  });
});

describe("showing what was read", () => {
  const events = [...variants()].flatMap(([label, raw]) => {
    const content = readEventContent(raw);
    return content ? [{ label, event: { ...content, id: label, canEdit: true } }] : [];
  });

  const layouts = {
    vertical: null,
    horizontal: JSON.stringify({ axis: "horizontal", direction: "forward", base: "bottom" }),
  };
  it.each(Object.entries(layouts))("draws every variant on a %s timeline", (_, layout) => {
    if (layout) localStorage.setItem(LAYOUT_KEY, layout);
    render(<Timeline events={events.map((e) => e.event)} onEditEvent={() => {}} onChangeEvent={async () => true} />);
    const drawn = (selector: string) => document.querySelectorAll(selector).length;
    expect(drawn(".event-series")).toBe(events.length);
    // Of names that don't fit beside a vertical one, only the near ones are
    // in the page.
    if (layout) expect(drawn(".event-modal-label")).toBe(events.length);
  }, 30_000);

  it("computes with every variant", () => {
    for (const { label, event } of events) {
      expect(() => {
        if (event.rank) rankAtEnd([event.rank]);
        const [first] = expandOccurrences(event, new Date(now - 24 * HOUR), new Date(now + 24 * HOUR));
        const change = { startTime: iso(HOUR), endTime: iso(2 * HOUR) };
        applyTimelineChange(event, change, null);
        if (first) applyTimelineChange(event, change, first.recurrenceId);
      }, label).not.toThrow();
    }
  });

  // One field at a time is enough here: each is shown by its own control.
  it.each(["edit", "view"])("opens every variant to %s", (mode) => {
    for (const { event } of events) {
      render(
        <EventEditPanel
          event={{ ...event, canEdit: mode === "edit" }}
          occurrence={new Date(event.startTime)}
          onSave={async () => true}
          onDelete={() => {}}
          onLeave={() => {}}
          onShare={() => {}}
          onClose={() => {}}
          returnFocus={() => {}}
        />
      );
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      cleanup();
    }
  }, 60_000);

  it("offers to share every variant", () => {
    const session = testSession();
    for (const { event } of events) {
      render(<ShareEvent session={session} event={event} onClose={() => {}} />);
      cleanup();
    }
  }, 30_000);
});

describe("counted repeats and weekday filters", () => {
  const from = new Date("2026-09-01T00:00:00.000Z");
  const to = new Date("2026-09-08T00:00:00.000Z");
  const starts = (startTime: string, recurrence: EventContent["recurrence"]) =>
    expandOccurrences({ startTime, recurrence }, from, to).map((o) => o.start.toISOString());

  it("handles long series", () => {
    const began = performance.now();
    expect(starts("2020-01-01T00:00:00.000Z", { freq: "MINUTELY", interval: 1, count: 1e9 })).toHaveLength(500);
    expect(starts("2020-01-01T00:00:00.000Z", { freq: "MINUTELY", interval: 1, count: 1e9, byDay: ["MO"] })).toHaveLength(500);
    // A Tuesday every 7 days is never a Monday.
    expect(starts("2026-01-06T00:00:00.000Z", { freq: "DAILY", interval: 7, byDay: ["MO"] })).toEqual([]);
    expect(performance.now() - began).toBeLessThan(1000);
  });

  it("ends a counted series at the same occurrence as walking it from the start", () => {
    const start = Date.parse("2026-06-03T07:30:00.000Z"); // a Wednesday
    const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
    const HOURS = { HOURLY: 1, DAILY: 24 } as const;
    for (const freq of ["HOURLY", "DAILY"] as const) {
      for (const interval of [1, 2, 3, 5, 7, 36]) {
        for (const byDay of [undefined, ["WE"], ["MO", "FR"], ["TU", "WE", "TH"]] as const) {
          for (const count of [1, 2, 13, 14, 40, 91, 92, 500, 2200]) {
            const all: number[] = [];
            for (let i = 0; all.length < count && i < 100_000; i++) {
              const at = start + i * interval * HOURS[freq] * HOUR;
              if (at > to.getTime()) break;
              if (!byDay || (byDay as readonly string[]).includes(WEEKDAYS[new Date(at).getUTCDay()]!)) all.push(at);
            }
            const expected = all.filter((at) => at >= from.getTime()).map((at) => new Date(at).toISOString());
            const rule = { freq, interval, count, ...(byDay ? { byDay: [...byDay] } : {}) };
            expect(starts(new Date(start).toISOString(), rule), JSON.stringify(rule)).toEqual(expected);
          }
        }
      }
    }
    // Every other week, starting mid-week.
    const biweekly = { freq: "WEEKLY", interval: 2, byDay: ["MO", "WE", "FR"] } as const;
    const all = [];
    for (let day = 0; all.length < 60; day++) {
      const at = new Date(start + day * 24 * HOUR);
      const week = Math.floor((day + 2) / 7); // weeks since the start's Monday
      if (week % 2 === 0 && [1, 3, 5].includes(at.getUTCDay())) all.push(at.toISOString());
    }
    for (const count of [18, 19, 20, 21, 22, 60]) {
      expect(starts(new Date(start).toISOString(), { ...biweekly, byDay: [...biweekly.byDay], count })).toEqual(
        all.slice(0, count).filter((at) => at >= from.toISOString() && at <= to.toISOString())
      );
    }
  });
});

describe("content without a start", () => {
  it("can have a deadline, which is left out when it can't be used, and stays stored", () => {
    for (const deadline of ["2027-01-14", "2027-01-14T16:00:00.000Z"]) {
      expect(readEventContent({ title: "Card", deadline })?.deadline).toBe(deadline);
    }
    for (const deadline of ["2027-02-30", "14 January", 5, null, { days: 2 }, "2027-01-14T10:00"]) {
      const read = readEventContent({ title: "Card", deadline })!;
      expect(read.title).toBe("Card");
      expect(read.deadline, String(deadline)).toBeUndefined();
      expect(storedContent(read, { title: "Cards" })).toEqual({ title: "Cards", deadline });
      expect(storedContent(read, { deadline: "2027-01-15" }).deadline).toBe("2027-01-15");
    }
    // Next to a repeat it isn't used, and removing the repeat doesn't bring
    // it back.
    const startTime = "2027-01-14T09:00:00.000Z";
    const recurrence = { freq: "DAILY", interval: 1 };
    const read = readEventContent({ title: "Card", startTime, recurrence, deadline: "2027-01-14" })!;
    expect(read.deadline).toBeUndefined();
    expect(storedContent(read, { title: "Cards" }).deadline).toBe("2027-01-14");
    expect(storedContent(read, { recurrence: undefined }).deadline).toBeUndefined();
  });

  it("is read as a goal, and one with a broken start isn't", () => {
    expect(readEventContent({ title: "Learn Spanish" })).toMatchObject({ title: "Learn Spanish" });
    expect(readEventContent({ title: "Learn Spanish" })).not.toHaveProperty("startTime", expect.anything());
    for (const raw of [{}, { important: true }, { title: 7 }]) expect(readEventContent(raw)).toBeNull();
    for (const startTime of [null, "someday", 7]) expect(readEventContent({ title: "x", startTime })).toBeNull();
  });

  it("shows nothing that needs a start, and doesn't bring it to life with one", () => {
    const { startTime, ...noStart } = full;
    const read = readEventContent(noStart)!;
    for (const field of START_FIELDS) expect(read[field], field).toBeUndefined();
    // Untouched, it is saved as it was. With a start, only what was seen is.
    expect(storedContent(read, { title: "New" })).toEqual({ ...noStart, title: "New" });
    const started = storedContent(read, { startTime });
    for (const field of START_FIELDS) expect(started[field], field).toBeUndefined();
    expect(started).toMatchObject({ startTime, later: { kept: true } });
  });

  it("leaves nothing unusable behind when its start is removed", () => {
    const read = readEventContent({ title: "x", startTime: iso(0), endTime: "never" })!;
    expect(storedContent(read, { startTime: undefined }).endTime).toBeUndefined();
  });

  it("is still there offline", () => {
    const session = testSession();
    saveSession(session);
    const goal = { id: "g", title: "Learn Spanish", canEdit: true };
    saveEventCache(session.userId, [goal]);
    expect(loadEventCache(session.userId)).toEqual([goal]);
  });
});
