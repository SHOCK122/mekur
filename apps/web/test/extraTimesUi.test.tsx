import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EventContent } from "@schedule-app/shared";
import { EventEditPanel } from "../src/components/EventEditPanel.js";
import { Timeline } from "../src/components/Timeline.js";
import type { DecryptedEvent } from "../src/lib/events.js";
import { mergeChanges } from "../src/lib/mergeChanges.js";
import { NewEventForm } from "../src/components/NewEventForm.js";

/** One item at several times a day, on the timeline and in the panel. */
const tzid = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (value: string) => new Date(value).toISOString();
const teeth = {
  id: "e1",
  title: "Teeth",
  startTime: at("2027-06-07T07:30"),
  endTime: at("2027-06-07T08:00"),
  canEdit: true,
  recurrence: { freq: "DAILY", interval: 1, tzid, extraTimes: ["21:15"] },
} as DecryptedEvent;
const times = (extraTimes: string[]) => ({ freq: "DAILY", interval: 1, tzid, extraTimes });

// 800px wide in jsdom, for the day around noon on Thursday the 10th.
const HOUR_PX = 800 / 24;
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 5, 10, 12) }));
afterEach(() => vi.useRealTimers());

function show(event = teeth) {
  const onChange = vi.fn();
  /** Keeps what was changed, as the app does. */
  function Shown() {
    const [shown, setShown] = useState(event);
    return (
      <Timeline
        events={[shown]}
        onEditEvent={() => {}}
        onChangeEvent={(_id, changes: Partial<EventContent>) => {
          onChange(changes);
          setShown((now) => ({ ...now, ...changes }));
        }}
      />
    );
  }
  render(<Shown />);
  return onChange;
}
const lefts = () =>
  [...screen.getByTestId("event-series-e1").querySelectorAll<HTMLElement>(".event-modal")].map((o) => Math.round(parseFloat(o.style.left) / HOUR_PX * 60));
const move = (element: Element, hours: number) => {
  fireEvent.pointerDown(element, { clientX: 400, clientY: 100 });
  fireEvent.pointerMove(screen.getByLabelText("Timeline events"), { clientX: 400 + hours * HOUR_PX, clientY: 100 });
};
const drop = () => fireEvent.pointerUp(screen.getByLabelText("Timeline events"));
const label = () => screen.getByRole("button", { name: "Teeth" });
const announced = () => screen.getByTestId("timeline-announcer").textContent;

describe("dragging one of an item's times", () => {
  it("leaves the others, and the preview shows what the drop gives", async () => {
    const onChange = show();
    expect(lefts()).toEqual([450, 1275]);
    move(label(), 1);
    expect(lefts()).toEqual([510, 1275]);
    drop();
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange).toHaveBeenCalledWith({ startTime: at("2027-06-07T08:30"), endTime: at("2027-06-07T09:00"), history: history("08:30", "07:30") });
    expect(lefts()).toEqual([510, 1275]);
  });

  it("says when it lands on another, on screen and to screen readers, until undone", async () => {
    const onChange = show();
    move(label(), 13.75);
    drop();
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange.mock.calls[0]![0]).toMatchObject({ startTime: at("2027-06-07T21:15"), recurrence: { freq: "DAILY", interval: 1, tzid } });
    expect(lefts()).toEqual([1275]);
    const note = /^Teeth already repeats at 9:15\sPM\. The two times are now one\.$/;
    expect(announced()).toMatch(note);
    expect(screen.getAllByText(note)).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
    await waitFor(() => expect(lefts()).toEqual([450, 1275]));
    expect(screen.queryByText(note)).toBeNull();
  });

  it("resizes from the edge of any of them", async () => {
    const onChange = show();
    move(screen.getAllByRole("separator", { name: "Adjust start of Teeth" })[1]!, -1);
    drop();
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    // The evening starts earlier, and both last an hour longer.
    expect(onChange).toHaveBeenCalledWith({ endTime: at("2027-06-07T09:00"), recurrence: times(["20:15"]), history: history("20:15", "21:15") });
  });
});

/** Says that the time now at `at` was first at `name`, so that what was
 * checked off stays with it (occurrenceKeys.ts). */
const history = (at: string, name: string) => [{ id: 0, unit: "day", from: Date.UTC(2027, 5, 7) / 86_400_000, times: [{ at, name }] }];

describe("the arrow keys, with several times a day", () => {
  it("keep to the time they started on, also past another and after saving", async () => {
    const onChange = show({ ...teeth, recurrence: { ...teeth.recurrence!, extraTimes: ["08:00"] } });
    label().focus();
    // Quarters of an hour: 07:30 to 08:15, past 08:00.
    for (let i = 0; i < 3; i++) fireEvent.keyDown(label(), { key: "ArrowRight" });
    expect(announced()).toMatch(/^Teeth moved to Thu, Jun 10, 8:15\sAM until/);
    expect(lefts()).toEqual([480, 495]);
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(onChange.mock.calls[0]![0]).toMatchObject({ startTime: at("2027-06-07T08:00"), recurrence: times(["08:15"]) });

    fireEvent.keyDown(label(), { key: "ArrowRight" });
    expect(announced()).toMatch(/8:30\sAM until/);
    expect(lefts()).toEqual([480, 510]);
    fireEvent.blur(label());
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    expect(onChange.mock.calls[1]![0]).toEqual({ recurrence: times(["08:30"]), history: history("08:30", "07:30") });
  });
});

describe("the edit panel, for an item with several times a day", () => {
  function edit() {
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <EventEditPanel event={teeth} onSave={onSave} onDelete={vi.fn()} onLeave={vi.fn()} onShare={vi.fn()} onClose={vi.fn()} returnFocus={vi.fn()} />
    );
    const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
    const save = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      return onSave.mock.calls[0]![0];
    };
    return { type, save };
  }

  it("keeps the times when something else is saved", async () => {
    const { type, save } = edit();
    type("Title", "Brush");
    type("Repeat until", "2027-07-01");
    expect(await save()).toMatchObject({ title: "Brush", recurrence: times(["21:15"]) });
  });

  it("moves only the start's time, which another can then come before", async () => {
    const { type, save } = edit();
    type("Starts", "2027-06-07T22:00");
    type("Ends (optional)", "2027-06-07T22:10");
    expect(await save()).toEqual({
      startTime: at("2027-06-07T21:15"),
      endTime: at("2027-06-07T21:25"),
      recurrence: times(["22:00"]),
      history: history("22:00", "07:30"),
    });
  });

  it("says when the start is typed onto another time", async () => {
    const { type, save } = edit();
    expect(screen.queryByText(/The two become one/)).toBeNull();
    type("Starts", "2027-06-07T21:15");
    type("Ends (optional)", "2027-06-07T21:20");
    expect(screen.getByText("It already repeats at this time. The two become one.").closest("[role=status]")).not.toBeNull();
    expect((await save()).recurrence).toEqual({ freq: "DAILY", interval: 1, tzid });
  });

  it("doesn't take a skip restored in the panel for another device's change", async () => {
    const skipped = { ...teeth, skippedOccurrences: [at("2027-06-08T21:15")] };
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <EventEditPanel event={skipped} onSave={onSave} onDelete={vi.fn()} onLeave={vi.fn()} onShare={vi.fn()} onClose={vi.fn()} returnFocus={vi.fn()} />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Restore/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const stored = { ...skipped, ...onSave.mock.calls[0]![0] };
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2027-06-07T07:45" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    const [changes, shown] = onSave.mock.calls[1]!;
    expect(mergeChanges(shown, changes, stored).startTime).toBe(at("2027-06-07T07:45"));
  });
});

describe("the fields for extra times", () => {
  const field = (n: number) => screen.getByLabelText<HTMLInputElement>(`Extra time ${n}`);
  const type = (n: number, value: string) => fireEvent.change(field(n), { target: { value } });
  const add = () => fireEvent.click(screen.getByRole("button", { name: "Add a time" }));
  const remove = (n: number) => fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Remove extra time ${n}\\b`) }));
  const status = () => screen.getByRole("group", { name: /^Also at/ }).querySelector("[role=status]")!;

  function create() {
    const onCreate = vi.fn().mockResolvedValue(true);
    render(<NewEventForm onCreate={onCreate} nextRank={() => "a"} />);
    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Teeth" } });
    fireEvent.change(screen.getByLabelText("Start time"), { target: { value: "2027-06-07T07:30" } });
    fireEvent.click(screen.getByRole("button", { name: /Repeat/ }));
    return async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add event" }));
      await waitFor(() => expect(onCreate).toHaveBeenCalled());
      return onCreate.mock.calls[0]![0];
    };
  }
  function edit(event = teeth) {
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

  it("add times to a new item, with focus on each new field", async () => {
    const save = create();
    add();
    expect(field(1)).toHaveFocus();
    type(1, "21:15");
    add();
    expect(field(2)).toHaveFocus();
    type(2, "12:00");
    // They stay in place while they are typed.
    expect(field(1)).toHaveValue("21:15");
    expect((await save()).recurrence).toEqual(times(["12:00", "21:15"]));
  });

  it("aren't saved while one is empty", () => {
    create();
    add();
    expect(field(1)).toBeInvalid();
    type(1, "21:15");
    expect(field(1)).toBeValid();
  });

  it("explain a time that is there already, and save it once", async () => {
    const save = create();
    add();
    type(1, "07:30");
    expect(status()).toHaveTextContent(/^It already starts at 7:30\sAM\. It’s saved once\.$/);
    expect(field(1)).toHaveAccessibleDescription(/already starts/);
    type(1, "21:15");
    expect(status()).toBeEmptyDOMElement();
    add();
    type(2, "21:15");
    expect(status()).toHaveTextContent(/^9:15\sPM is already in the list\. It’s saved once\.$/);
    expect((await save()).recurrence).toEqual(times(["21:15"]));
  });

  it("say what was removed, and keep focus near", () => {
    create();
    for (const [i, time] of ["12:00", "18:00", "21:15"].entries()) {
      add();
      type(i + 1, time);
    }
    remove(2);
    expect(status()).toHaveTextContent(/^6:00\sPM removed\.$/);
    expect(screen.getByRole("button", { name: /^Remove extra time 2, 9:15\sPM$/ })).toHaveFocus();
    remove(2);
    expect(screen.getByRole("button", { name: /^Remove extra time 1, 12:00\sPM$/ })).toHaveFocus();
    remove(1);
    expect(screen.getByRole("button", { name: "Add a time" })).toHaveFocus();
  });

  it("stop at 11, and say so", () => {
    create();
    for (let i = 0; i < 12; i++) add();
    expect(screen.getAllByLabelText(/^Extra time/)).toHaveLength(11);
    expect(screen.getByRole("button", { name: "Add a time" })).toHaveAttribute("aria-disabled", "true");
    expect(status()).toHaveTextContent("At most 11 extra times.");
  });

  it("go when the unit is hours or minutes", async () => {
    const save = create();
    add();
    type(1, "21:15");
    const unit = (value: string) => fireEvent.change(screen.getByLabelText("Repeat unit"), { target: { value } });
    for (const value of ["WEEKLY", "MONTHLY", "YEARLY"]) {
      unit(value);
      expect(field(1)).toHaveValue("21:15");
    }
    unit("HOURLY");
    expect(screen.queryByRole("button", { name: "Add a time" })).toBeNull();
    unit("DAILY");
    expect(screen.queryByLabelText("Extra time 1")).toBeNull();
    expect((await save()).recurrence).toEqual({ freq: "DAILY", interval: 1, tzid });
  });

  it("change a stored time with its skips, and only that", async () => {
    const save = edit({ ...teeth, skippedOccurrences: [at("2027-06-08T07:30"), at("2027-06-08T21:15")] });
    type(1, "21:45");
    expect(await save()).toEqual({
      recurrence: times(["21:45"]),
      skippedOccurrences: [at("2027-06-08T07:30"), at("2027-06-08T21:45")],
      history: history("21:45", "21:15"),
    });
  });

  it("remove one from a stored item, and add one to another", async () => {
    const save = edit();
    remove(1);
    add();
    type(1, "12:00");
    // What was checked off before is still read as it was.
    expect(await save()).toEqual({ recurrence: times(["12:00"]), history: [expect.objectContaining({ id: 0 }), expect.objectContaining({ id: 1 })] });
  });

  it("keep the new length when the end is changed too", async () => {
    const save = edit();
    type(1, "21:45");
    fireEvent.change(screen.getByLabelText("Ends (optional)"), { target: { value: "2027-06-07T07:45" } });
    expect(await save()).toEqual({ recurrence: times(["21:45"]), endTime: at("2027-06-07T07:45"), history: history("21:45", "21:15") });
  });

  it("name the time zone they are in when it isn't this device's", () => {
    edit({ ...teeth, recurrence: { ...teeth.recurrence!, tzid: "Pacific/Auckland" } });
    expect(screen.getByRole("group", { name: "Also at (optional; Pacific/Auckland time)" })).toBeInTheDocument();
  });

  it("are described to someone who can only view it", () => {
    edit({ ...teeth, canEdit: false });
    expect(screen.getByText(/^Repeats every day at 7:30\sAM and 9:15\sPM$/)).toBeInTheDocument();
  });
});
