import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewEventForm } from "../src/components/NewEventForm.js";
import { Timeline } from "../src/components/Timeline.js";
import { isClick, roundToZoom, timeAtPoint } from "../src/lib/timelineInteraction.js";
import type { Orientation } from "../src/lib/timeline.js";
import { withHorizontalLayout } from "./horizontalLayout.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const deviceZone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "America/New_York";
});
afterAll(() => {
  if (deviceZone === undefined) delete process.env.TZ;
  else process.env.TZ = deviceZone;
});

describe("timeAtPoint", () => {
  const viewport = { width: 1000, height: 400, laneSize: 28 };
  const at = (orientation: Orientation) => timeAtPoint(250, 100, orientation, viewport, 0, DAY) / HOUR;

  it("reads the time in every layout", () => {
    expect(at({ axis: "horizontal", direction: "forward", base: "bottom" })).toBe(6);
    expect(at({ axis: "horizontal", direction: "reverse", base: "top" })).toBe(18);
    expect(at({ axis: "vertical", direction: "forward", base: "left" })).toBe(6);
    expect(at({ axis: "vertical", direction: "reverse", base: "right" })).toBe(18);
  });
});

describe("roundToZoom", () => {
  const round = (iso: string, spanMs: number, zone: string) =>
    roundToZoom(Date.parse(iso), spanMs, zone).toISOString();

  it("rounds to a step that suits the zoom", () => {
    const time = "2027-01-05T15:22:41.300Z";
    expect(round(time, 60_000, "UTC")).toBe("2027-01-05T15:22:41.000Z");
    expect(round(time, HOUR, "UTC")).toBe("2027-01-05T15:22:30.000Z");
    expect(round(time, DAY, "UTC")).toBe("2027-01-05T15:30:00.000Z");
    expect(round(time, 7 * DAY, "UTC")).toBe("2027-01-05T15:00:00.000Z");
    expect(round(time, 14 * DAY, "UTC")).toBe("2027-01-05T15:00:00.000Z");
    expect(round(time, 10 * 365 * DAY, "UTC")).toBe("2027-01-06T00:00:00.000Z");
  });

  it("rounds by the local clock, also after it changes", () => {
    // Kathmandu is 5:45 ahead, so its hours start at a quarter past in UTC.
    expect(round("2027-01-05T15:22:00Z", 7 * DAY, "Asia/Kathmandu")).toBe("2027-01-05T15:15:00.000Z");
    // Clocks went forward at 02:00 that night.
    expect(round("2025-03-09T15:40:00Z", 14 * DAY, "America/New_York")).toBe("2025-03-09T16:00:00.000Z");
    expect(round("2025-03-09T15:40:00Z", 365 * DAY, "America/New_York")).toBe("2025-03-09T05:00:00.000Z");
  });
});

describe("clicking an empty spot", () => {
  withHorizontalLayout();

  function setup() {
    const onNewEvent = vi.fn();
    const onEditEvent = vi.fn();
    const start = new Date();
    render(
      <Timeline
        events={[{ id: "e1", title: "Dentist", startTime: start.toISOString(), canEdit: true, rank: "m" } as never]}
        onEditEvent={onEditEvent}
        onChangeEvent={vi.fn()}
        onNewEvent={onNewEvent}
      />
    );
    const viewport = screen.getByLabelText("Timeline events");
    return { onNewEvent, onEditEvent, viewport, canvas: viewport.querySelector(".timeline-canvas")! };
  }
  // jsdom has no layout, so the canvas is at 0,0 and the view is 800px wide.
  const press = (canvas: Element, viewport: Element, moves: number[], init: object = {}) => {
    fireEvent.pointerDown(canvas, { clientX: 400, clientY: 50, isPrimary: true, pointerType: "mouse", ...init });
    for (const x of moves) fireEvent.pointerMove(viewport, { clientX: 400 + x, clientY: 50 });
    fireEvent.pointerUp(viewport);
    fireEvent.click(canvas, { clientX: 400 + (moves.at(-1) ?? 0), clientY: 50 });
  };

  it("starts an event at that time, rounded", () => {
    const { onNewEvent, canvas, viewport } = setup();
    press(canvas, viewport, []);
    expect(onNewEvent).toHaveBeenCalledTimes(1);
    const at: Date = onNewEvent.mock.calls[0]![0];
    expect(at.getTime() % (15 * 60_000)).toBe(0);
    expect(Math.abs(at.getTime() - Date.now())).toBeLessThanOrEqual(8 * 60_000);
  });

  it("counts a small movement as a click, and a drag as panning", () => {
    const { onNewEvent, canvas, viewport } = setup();
    press(canvas, viewport, [2, 3]);
    expect(onNewEvent).toHaveBeenCalledTimes(1);
    press(canvas, viewport, [20]);
    // Back where it began, it was still a drag.
    press(canvas, viewport, [20, 0]);
    expect(onNewEvent).toHaveBeenCalledTimes(1);
    expect(isClick(8, 0, "touch")).toBe(true);
    expect(isClick(8, 0, "mouse")).toBe(false);
  });

  it("ignores other buttons, a second finger, a cancelled touch and presses on events", () => {
    const { onNewEvent, onEditEvent, canvas, viewport } = setup();
    press(canvas, viewport, [], { button: 2 });
    press(canvas, viewport, [], { button: 1 });

    fireEvent.pointerDown(canvas, { clientX: 400, clientY: 50, isPrimary: true, pointerType: "touch" });
    fireEvent.pointerDown(canvas, { clientX: 500, clientY: 50, isPrimary: false, pointerType: "touch" });
    fireEvent.click(canvas, { clientX: 400, clientY: 50 });

    fireEvent.pointerDown(canvas, { clientX: 400, clientY: 50, isPrimary: true, pointerType: "touch" });
    fireEvent.pointerCancel(viewport);
    fireEvent.click(canvas, { clientX: 400, clientY: 50 });

    // A scrollbar belongs to the viewport itself.
    fireEvent.pointerDown(viewport, { clientX: 400, clientY: 50, isPrimary: true, pointerType: "mouse" });
    fireEvent.click(viewport, { clientX: 400, clientY: 50 });

    const label = screen.getByRole("button", { name: /^Dentist/ });
    fireEvent.pointerDown(label, { clientX: 400, clientY: 50, isPrimary: true, pointerType: "mouse" });
    fireEvent.pointerUp(label);
    fireEvent.click(label);
    expect(onEditEvent).toHaveBeenCalledTimes(1);
    expect(onNewEvent).not.toHaveBeenCalled();
  });

  it("has a button that starts one in the middle of the view", async () => {
    const { onNewEvent } = setup();
    const button = screen.getByRole("button", { name: "New event" });
    expect(button).toHaveAccessibleDescription("Starts in the middle of the view.");
    await userEvent.click(button);
    expect(Math.abs(onNewEvent.mock.calls[0]![0].getTime() - Date.now())).toBeLessThanOrEqual(8 * 60_000);
  });
});

describe("the form for a time picked on the timeline", () => {
  const picked = new Date("2027-03-02T14:15:00.000Z");
  function setup(onCreate = vi.fn().mockResolvedValue(true)) {
    const onPickedClose = vi.fn();
    const form = (pickedStart: Date | null, saveError: string | null = null) => (
      <NewEventForm
        onCreate={onCreate}
        nextRank={() => "m"}
        pickedStart={pickedStart}
        onPickedClose={onPickedClose}
        saveError={saveError}
      />
    );
    const { rerender } = render(form(null));
    return { onCreate, onPickedClose, show: (at: Date | null, error?: string) => rerender(form(at, error)), user: userEvent.setup() };
  }
  const inDialog = () => screen.getByRole("dialog", { name: "New event" });
  const titles = () => screen.getAllByLabelText<HTMLInputElement>("Event title").map((e) => e.value);

  it("keeps what was typed, starts at the picked time, and focuses the title", async () => {
    const { show, user, onCreate, onPickedClose } = setup();
    await user.type(screen.getByLabelText("Event title"), "Bedt");
    show(picked);
    expect(titles()).toEqual(["Bedt", "Bedt"]);
    expect(inDialog()).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard("ime");
    expect(inDialog().querySelector<HTMLInputElement>('input[aria-label="Start time"]')!.value).toMatch(/^2027-03-02T09:15/);
    await user.keyboard("{Enter}");
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: "Bedtime", startTime: picked.toISOString(), rank: "m" }));
    expect(onPickedClose).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(["", ""]);
  });

  it.each([
    ["the title", "Event title", "Lunch"],
    ["the start", "Start time", "2027-03-02T12:00"],
  ])("stays open with %s that was changed while the item was being saved", async (_, field, value) => {
    let finish!: (saved: boolean) => void;
    const { show, user, onCreate, onPickedClose } = setup(vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve))));
    show(picked);
    await user.keyboard("Breakfast{Enter}");
    const changed = within(inDialog()).getByLabelText<HTMLInputElement>(field);
    fireEvent.change(changed, { target: { value } });
    finish(true);
    expect(await within(inDialog()).findByText("“Breakfast” added. What you typed since is still here.")).toBeInTheDocument();
    expect(changed.value).toContain(value);
    expect(onPickedClose).not.toHaveBeenCalled();
    onCreate.mockResolvedValue(true);
    await user.type(within(inDialog()).getByLabelText("Event title"), "!{Enter}");
    await waitFor(() => expect(onPickedClose).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledTimes(2);
  });

  it("saves nothing on Cancel, and keeps the text but not the picked time", async () => {
    const { show, user, onCreate, onPickedClose } = setup();
    show(picked);
    await user.keyboard("Bedtime");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onPickedClose).toHaveBeenCalledTimes(1);
    show(null);
    expect(onCreate).not.toHaveBeenCalled();
    expect(titles()).toEqual(["Bedtime"]);
    expect(screen.getByLabelText<HTMLInputElement>("Start time").value).not.toMatch(/^2027-03-02/);
  });

  it("tells a repeated hour's second pass from its first", async () => {
    const { show, user, onCreate } = setup();
    // 01:30 for the second time that night.
    const second = new Date("2025-11-02T06:30:00.000Z");
    show(second);
    await user.keyboard("Reading{Enter}");
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ startTime: second.toISOString() }));
  });

  it("stays open, saying why, when saving fails", async () => {
    const { show, user, onPickedClose } = setup(vi.fn().mockResolvedValue(false));
    show(picked);
    await user.keyboard("Bedtime{Enter}");
    show(picked, "Could not create the event");
    expect(onPickedClose).not.toHaveBeenCalled();
    expect(inDialog()).toHaveTextContent("Could not create the event");
    expect(titles()).toEqual(["Bedtime", "Bedtime"]);
  });
});
