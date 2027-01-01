import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EventContent, RecurrenceRule } from "@schedule-app/shared";
import { EventEditPanel } from "../src/components/EventEditPanel.js";
import { NewEventForm } from "../src/components/NewEventForm.js";
import { Timeline } from "../src/components/Timeline.js";
import type { DecryptedEvent } from "../src/lib/events.js";
import { mergeChanges } from "../src/lib/mergeChanges.js";
import { withHorizontalLayout } from "./horizontalLayout.js";

/** Choosing the days of a weekly repeat. 2027-01-04 is a Monday. */
const tzid = Intl.DateTimeFormat().resolvedOptions().timeZone;
const local = (value: string) => new Date(value).toISOString();
const group = () => screen.getByRole("group", { name: "Repeat on" });
const day = (name: string) => within(group()).getByRole("checkbox", { name });
const chosen = () =>
  within(group())
    .getAllByRole<HTMLInputElement>("checkbox")
    .filter((box) => box.checked)
    .map((box) => box.getAttribute("aria-label"));

/** After the one about having no time. */
const repeatStatus = () => screen.getAllByRole("status")[1]!;

function newEvent(start: string, end = "") {
  const onCreate = vi.fn().mockResolvedValue(true);
  render(<NewEventForm onCreate={onCreate} nextRank={() => "a"} />);
  fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Gym" } });
  fireEvent.change(screen.getByLabelText("Start time"), { target: { value: start } });
  fireEvent.change(screen.getByLabelText("End time (optional)"), { target: { value: end } });
  fireEvent.click(screen.getByRole("button", { name: /repeat/i }));
  fireEvent.change(screen.getByLabelText("Repeat unit"), { target: { value: "WEEKLY" } });
  const add = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Add event" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    return onCreate.mock.calls[0]![0];
  };
  return { add, onCreate };
}

function edit(recurrence: RecurrenceRule, more: Partial<DecryptedEvent> = {}) {
  const event = {
    id: "e1",
    title: "Gym",
    startTime: local("2027-01-04T09:00"),
    endTime: local("2027-01-04T10:00"),
    canEdit: true,
    recurrence,
    ...more,
  } as DecryptedEvent;
  const onSave = vi.fn().mockResolvedValue(true);
  render(
    <EventEditPanel event={event} onSave={onSave} onDelete={vi.fn()} onLeave={vi.fn()} onShare={vi.fn()} onClose={vi.fn()} returnFocus={vi.fn()} />
  );
  return async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    return onSave.mock.calls[0]![0];
  };
}

describe("a new weekly repeat", () => {
  it("starts with its start's day, and can have others", async () => {
    const { add } = newEvent("2027-01-05T09:00");
    expect(chosen()).toEqual(["Tuesday"]);
    fireEvent.click(day("Thursday"));
    expect((await add()).recurrence).toEqual({ freq: "WEEKLY", interval: 1, byDay: ["TU", "TH"], tzid });
  });

  it("keeps at least one day, by keyboard too, and says so", async () => {
    const user = userEvent.setup();
    newEvent("2027-01-05T09:00");
    day("Tuesday").focus();
    await user.keyboard(" ");
    expect(chosen()).toEqual(["Tuesday"]);
    expect(day("Tuesday")).toHaveFocus();
    expect(repeatStatus()).toHaveTextContent("At least one day stays chosen.");
  });

  it("moves the start and end to the next chosen day, and says so", async () => {
    const { add } = newEvent("2027-01-02T09:00", "2027-01-02T10:30");
    const status = repeatStatus();
    expect(status).toBeEmptyDOMElement();
    fireEvent.click(within(group()).getByRole("button", { name: "Weekdays" }));
    expect(chosen()).toEqual(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
    const monday = new Date("2027-01-04T09:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    expect(status).toHaveTextContent(`Starts ${monday}, the next chosen day. The end moves with it.`);
    expect(await add()).toMatchObject({ startTime: local("2027-01-04T09:00"), endTime: local("2027-01-04T10:30") });
  });

  it("at a time picked on the timeline, also starts on a chosen day", async () => {
    const onCreate = vi.fn().mockResolvedValue(true);
    render(<NewEventForm onCreate={onCreate} nextRank={() => "a"} pickedStart={new Date("2027-01-02T09:00")} />);
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Event title"), { target: { value: "Gym" } });
    fireEvent.click(dialog.getByRole("button", { name: /repeat/i }));
    fireEvent.change(dialog.getByLabelText("Repeat unit"), { target: { value: "WEEKLY" } });
    fireEvent.click(dialog.getByRole("button", { name: "Weekdays" }));
    fireEvent.click(dialog.getByRole("button", { name: "Add event" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0].startTime).toBe(local("2027-01-04T09:00"));
  });

  it("can't be moved past when the repeat ends", () => {
    const { onCreate } = newEvent("2027-01-02T09:00");
    fireEvent.change(screen.getByLabelText("Repeat until"), { target: { value: "2027-01-03" } });
    fireEvent.click(within(group()).getByRole("button", { name: "Weekdays" }));
    fireEvent.click(screen.getByRole("button", { name: "Add event" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The repeat can't end before the event starts.");
    expect(onCreate).not.toHaveBeenCalled();
  });
});

it("without a start, says which day the event starts on instead of today", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-02T09:00") });
  try {
    const { add } = newEvent("2027-01-05T09:00");
    fireEvent.click(within(group()).getByRole("button", { name: "Weekdays" }));
    fireEvent.change(screen.getByLabelText("Start time"), { target: { value: "" } });
    expect(repeatStatus()).toHaveTextContent(/^Starts .*4.*, the next chosen day\.$/);
    expect((await add()).startTime).toBe(local("2027-01-04T09:00"));
  } finally {
    vi.useRealTimers();
  }
});

it.each<[string, () => void]>([
  ["interval", () => fireEvent.change(screen.getByLabelText("Repeat interval"), { target: { value: "2" } })],
  ["start", () => fireEvent.change(screen.getByLabelText("Start time"), { target: { value: "2027-01-06T09:00" } })],
])("what was said about the days goes once the %s is changed", (_, change) => {
  newEvent("2027-01-05T09:00");
  const status = repeatStatus();
  fireEvent.click(within(group()).getByRole("button", { name: "Weekdays" }));
  expect(status).toHaveTextContent("Monday to Friday chosen.");
  change();
  expect(status).toBeEmptyDOMElement();
});

describe("a repeat without a time zone, on days with other names here", () => {
  const deviceZone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "America/New_York";
  });
  afterAll(() => {
    if (deviceZone === undefined) delete process.env.TZ;
    else process.env.TZ = deviceZone;
  });
  // Wednesday in UTC, Tuesday evening in New York.
  const times = { startTime: "2027-01-06T01:00:00.000Z", endTime: "2027-01-06T02:00:00.000Z" };

  it.each([true, false])("opens with a very large interval (can edit: %s)", (canEdit) => {
    edit({ freq: "WEEKLY", interval: 1_000_000_000, byDay: ["TU"] }, { ...times, canEdit });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    if (canEdit) {
      // Choosing other days works too.
      fireEvent.click(day("Sunday"));
      fireEvent.click(day("Monday"));
      expect(chosen()).toEqual(["Sunday"]);
    } else {
      expect(screen.getByRole("button", { name: /remove from my schedule/i })).toBeEnabled();
    }
  });

  it("changing only the title saves only the title", async () => {
    const save = edit({ freq: "WEEKLY", interval: 2, byDay: ["TU"] }, times);
    expect(repeatStatus()).toBeEmptyDOMElement();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Swim" } });
    expect(await save()).toEqual({ title: "Swim" });
  });

  it("changing only the interval doesn't move the start", async () => {
    // Every 2 weeks, Monday and Tuesday in UTC can't be said in local days.
    const save = edit({ freq: "WEEKLY", interval: 2, byDay: ["MO", "TU"] }, times);
    fireEvent.change(screen.getByLabelText("Repeat interval"), { target: { value: "1" } });
    const changes = await save();
    expect(changes.recurrence).toMatchObject({ interval: 1, byDay: ["SU", "MO"] });
    expect(changes).not.toHaveProperty("startTime");
  });
});

describe("editing the days", () => {
  it("removing the start's day moves the start, and keeps the weeks", async () => {
    const save = edit(
      { freq: "WEEKLY", interval: 2, byDay: ["WE", "FR"], tzid },
      { startTime: local("2027-01-08T09:00"), endTime: local("2027-01-08T10:00") }
    );
    fireEvent.click(day("Friday"));
    expect(repeatStatus()).toHaveTextContent(/^Starts .*20.*, the next chosen day\./);
    const recurrence = { freq: "WEEKLY", interval: 2, byDay: ["WE"], tzid };
    const changes = await save();
    // The start wasn't typed, so it isn't passed on as if it was.
    expect(changes).toEqual({ recurrence });
    const base: EventContent = {
      title: "Gym",
      startTime: local("2027-01-08T09:00"),
      endTime: local("2027-01-08T10:00"),
      recurrence: { freq: "WEEKLY", interval: 2, byDay: ["WE", "FR"], tzid },
    };
    expect(mergeChanges(base, changes, base)).toEqual({
      startTime: local("2027-01-20T09:00"),
      endTime: local("2027-01-20T10:00"),
      recurrence,
    });
  });

  describe("while another device changes the event", () => {
    const base: EventContent = {
      title: "Gym",
      startTime: local("2027-01-04T09:00"),
      endTime: local("2027-01-04T10:00"),
      recurrence: { freq: "WEEKLY", interval: 1, byDay: ["MO", "WE"], tzid },
    };
    const both = async (save: () => Promise<Partial<EventContent>>, from: EventContent, theirs: Partial<EventContent>) => {
      const latest = { ...from, ...theirs };
      return { ...latest, ...mergeChanges(from, await save(), latest) };
    };

    it.each<[string, Partial<EventContent>, string, string | undefined]>([
      ["nothing", {}, "09:00", "10:00"],
      ["the time", { startTime: local("2027-01-04T15:00"), endTime: local("2027-01-04T16:00") }, "15:00", "16:00"],
      ["the end", { endTime: local("2027-01-04T11:00") }, "09:00", "11:00"],
      ["the end, removing it", { endTime: undefined }, "09:00", undefined],
    ])("removing the start's day keeps what was changed there: %s", async (_, theirs, start, end) => {
      const save = edit(base.recurrence!);
      fireEvent.click(day("Monday"));
      const result = await both(save, base, theirs);
      expect(result.startTime).toBe(local(`2027-01-06T${start}`));
      expect(result.endTime).toBe(end && local(`2027-01-06T${end}`));
      expect(result.recurrence!.byDay).toEqual(["WE"]);
    });

    it("an end typed along with the days goes with the start moved there", async () => {
      const save = edit(base.recurrence!);
      fireEvent.click(day("Monday"));
      fireEvent.change(screen.getByLabelText(/^Ends/), { target: { value: "2027-01-04T10:30" } });
      const theirs = { startTime: local("2027-01-04T15:00"), endTime: local("2027-01-04T16:00") };
      expect(await both(save, base, theirs)).toMatchObject({
        startTime: local("2027-01-06T15:00"),
        endTime: local("2027-01-06T16:30"),
      });
    });

    it("other days chosen there are refused, and skips made there go along", async () => {
      const monday = { ...base, recurrence: { ...base.recurrence!, byDay: ["MO" as const] } };
      const change = () => {
        const save = edit(monday.recurrence);
        fireEvent.click(day("Tuesday"));
        fireEvent.click(day("Monday"));
        return save;
      };
      const theirs = { recurrence: { ...monday.recurrence, byDay: ["MO" as const, "FR" as const] } };
      await expect(both(change(), monday, theirs)).rejects.toThrow(/the repeat/);
      cleanup();
      const skip = await both(change(), monday, { skippedOccurrences: [local("2027-01-11T09:00")] });
      expect(skip.skippedOccurrences).toEqual([local("2027-01-12T09:00")]);
    });
  });

  it("a start typed on another day goes to the next chosen one; the days stay", async () => {
    const save = edit({ freq: "WEEKLY", interval: 1, byDay: ["MO", "WE"], tzid });
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2027-01-05T09:00" } });
    fireEvent.change(screen.getByLabelText(/^Ends/), { target: { value: "2027-01-05T10:00" } });
    expect(chosen()).toEqual(["Monday", "Wednesday"]);
    expect(await save()).toEqual({ startTime: local("2027-01-06T09:00"), endTime: local("2027-01-06T10:00") });
  });

  it("a single day follows the start", async () => {
    const save = edit({ freq: "WEEKLY", interval: 1, byDay: ["MO"], tzid }, { endTime: undefined });
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2027-01-05T09:00" } });
    expect(chosen()).toEqual(["Tuesday"]);
    expect((await save()).recurrence.byDay).toEqual(["TU"]);
  });

  it("changing something else doesn't move a start that isn't on a chosen day", async () => {
    // From another client.
    const save = edit({ freq: "WEEKLY", interval: 1, byDay: ["WE"], tzid });
    expect(repeatStatus()).toBeEmptyDOMElement();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Swim" } });
    expect(await save()).toEqual({ title: "Swim" });
  });

  it("another unit has no days", async () => {
    const save = edit({ freq: "WEEKLY", interval: 1, byDay: ["MO", "WE"], tzid });
    fireEvent.change(screen.getByLabelText("Repeat unit"), { target: { value: "DAILY" } });
    expect(screen.queryByRole("group", { name: "Repeat on" })).not.toBeInTheDocument();
    expect((await save()).recurrence).toEqual({ freq: "DAILY", interval: 1, tzid });
  });
});

describe("on the timeline", () => {
  withHorizontalLayout();

  it("moving a series with the keyboard says which days it is on now", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-05T12:00") });
    try {
      const event = {
        id: "e1",
        title: "Gym",
        startTime: local("2027-01-05T23:50"),
        canEdit: true,
        recurrence: { freq: "WEEKLY", interval: 1, byDay: ["TU", "TH"], tzid },
      } as DecryptedEvent;
      render(<Timeline events={[event]} onEditEvent={() => {}} onChangeEvent={vi.fn()} />);
      const label = screen.getByRole("button", { name: /^Gym/ });
      label.focus();
      fireEvent.keyDown(label, { key: "ArrowRight" });
      expect(screen.getByTestId("timeline-announcer")).toHaveTextContent("Repeats every Wednesday and Friday.");
      fireEvent.keyDown(label, { key: "ArrowRight" });
      expect(screen.getByTestId("timeline-announcer")).not.toHaveTextContent("Repeats");
    } finally {
      vi.useRealTimers();
    }
  });
});
