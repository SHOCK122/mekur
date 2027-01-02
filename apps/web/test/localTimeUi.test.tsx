import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EventEditPanel } from "../src/components/EventEditPanel.js";
import { NewEventForm } from "../src/components/NewEventForm.js";
import { Timeline } from "../src/components/Timeline.js";
import type { DecryptedEvent } from "../src/lib/events.js";
import { expandOccurrences } from "../src/lib/recurrence.js";
import { withHorizontalLayout } from "./horizontalLayout.js";

/** Repeats without a time zone, as they used to be saved, on a device in
 * New York (see localTime.test.ts). */
const NEW_YORK = "America/New_York";
const deviceZone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = NEW_YORK;
});
afterAll(() => {
  if (deviceZone === undefined) delete process.env.TZ;
  else process.env.TZ = deviceZone;
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-07-05T12:00:00-04:00") });
});
afterEach(() => {
  vi.useRealTimers();
});

// Summer time in 2027 is still to come: should the rules there change, take a
// past year.
const winterStart = "2027-01-04T12:00:00.000Z"; // 07:00; at 08:00 in summer.
const pills = {
  id: "e1",
  title: "Pills",
  startTime: winterStart,
  endTime: "2027-01-04T12:30:00.000Z",
  canEdit: true,
  recurrence: { freq: "DAILY", interval: 1 },
  skippedOccurrences: ["2027-07-20T12:00:00.000Z"],
} as DecryptedEvent;

/** The time of day, in minutes, of the event on a date, and whether it is skipped. */
function on(event: DecryptedEvent, date: string) {
  const [occurrence] = expandOccurrences(event, new Date(`${date}T00:00`), new Date(`${date}T23:59`), { includeSkipped: true });
  const { start, skipped } = occurrence!;
  return { minutes: start.getHours() * 60 + start.getMinutes(), skipped };
}

describe("on the timeline", () => {
  withHorizontalLayout();

  const setUp = () => {
    const onChange = vi.fn().mockResolvedValue(true);
    render(<Timeline events={[pills]} onEditEvent={() => {}} onChangeEvent={onChange} />);
    const saved = async () => {
      await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      return { ...pills, ...onChange.mock.calls[0]![1] } as DecryptedEvent;
    };
    return { label: screen.getByRole("button", { name: /^Pills/ }), viewport: screen.getByLabelText("Timeline events"), saved };
  };

  it.each([-60, 60])("a series dragged by %i minutes stays where it is dropped, and keeps that time", async (minutes) => {
    const { label, viewport, saved } = setUp();
    // The day view is 800px wide.
    const clientX = 400 + (minutes / 1440) * 800;
    fireEvent.pointerDown(label, { clientX: 400, clientY: 100 });
    fireEvent.pointerMove(viewport, { clientX, clientY: 100 });
    fireEvent.pointerUp(viewport);
    const event = await saved();
    expect(event.recurrence?.tzid).toBe(NEW_YORK);
    for (const date of ["2027-07-05", "2027-12-05"]) {
      expect(Math.abs(on(event, date).minutes - (8 * 60 + minutes)), date).toBeLessThanOrEqual(1);
    }
    expect(on(event, "2027-07-20").skipped).toBe(true);
  });

  it.each([["ArrowLeft", -60], ["ArrowRight", 60]])("%s moves it step by step", async (key, minutes) => {
    const { label, saved } = setUp();
    label.focus();
    const left = () => parseFloat(screen.getByTestId("event-modal-e1").style.left);
    // A quarter of an hour a press.
    for (let i = 0; i < 4; i++) {
      const before = left();
      fireEvent.keyDown(label, { key });
      expect(left() - before).toBeCloseTo((Math.sign(minutes) * 800) / 96, 1);
    }
    const event = await saved();
    for (const date of ["2027-07-05", "2027-12-05"]) expect(on(event, date).minutes, date).toBe(8 * 60 + minutes);
    expect(on(event, "2027-07-20").skipped).toBe(true);
  });
});

describe("in the forms", () => {
  const panel = (event: DecryptedEvent) => {
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <EventEditPanel event={event} onSave={onSave} onDelete={vi.fn()} onLeave={vi.fn()} onShare={vi.fn()} onClose={vi.fn()} returnFocus={vi.fn()} />
    );
    return onSave;
  };

  it("a new daily repeat has this device's zone", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn().mockResolvedValue(true);
    render(<NewEventForm onCreate={onCreate} nextRank={() => "a"} />);
    await user.type(screen.getByLabelText("Event title"), "Pills");
    await user.click(screen.getByRole("button", { name: /repeat/i }));
    await user.click(screen.getByRole("button", { name: "Add event" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0].recurrence).toEqual({ freq: "DAILY", interval: 1, tzid: NEW_YORK });
  });

  it("editing the repeat of an older one adds it, and keeps its skips", async () => {
    const onSave = panel(pills);
    fireEvent.change(screen.getByLabelText("Repeat until"), { target: { value: "2027-12-24" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const changes = onSave.mock.calls[0]![0];
    expect(changes.recurrence.tzid).toBe(NEW_YORK);
    expect(on({ ...pills, ...changes }, "2027-07-20")).toEqual({ minutes: 7 * 60, skipped: true });
  });

  it("editing its start does too", async () => {
    const onSave = panel(pills);
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2027-01-04T09:00" } });
    fireEvent.change(screen.getByLabelText(/^Ends/), { target: { value: "2027-01-04T09:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(on({ ...pills, ...onSave.mock.calls[0]![0] }, "2027-07-20")).toEqual({ minutes: 9 * 60, skipped: true });
  });

  it("editing something else leaves the repeat alone", async () => {
    const onSave = panel(pills);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Vitamins" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ title: "Vitamins" }, expect.anything()));
  });

  it("hours and minutes have no zone", async () => {
    const onSave = panel({ ...pills, skippedOccurrences: undefined, recurrence: { freq: "DAILY", interval: 1, tzid: NEW_YORK } });
    fireEvent.change(screen.getByLabelText("Repeat unit"), { target: { value: "HOURLY" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ recurrence: { freq: "HOURLY", interval: 1 } }, expect.anything()));
  });
});
