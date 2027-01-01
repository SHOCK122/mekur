import { describe, expect, it, vi } from "vitest";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Timeline } from "../src/components/Timeline.js";
import { withHorizontalLayout } from "./horizontalLayout.js";

const handle = () => screen.getByRole("button", { name: "Time columns" });
const shown = () => [...document.querySelectorAll<HTMLElement>(".time-column")].map((c) => c.dataset.column);

function setup() {
  const onNewEvent = vi.fn();
  render(<Timeline events={[]} onEditEvent={() => {}} onNewEvent={onNewEvent} />);
  const frame = document.querySelector<HTMLElement>(".timeline-frame")!;
  // jsdom has no layout.
  frame.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 320, width: 600, height: 320 }) as DOMRect;
  const click = (element: Element, clientX: number, pointerType = "mouse", to = clientX) => {
    fireEvent.pointerDown(element, { clientX, clientY: 100, pointerType });
    if (to !== clientX) fireEvent.pointerMove(element, { clientX: to, clientY: 100, pointerType });
    fireEvent.pointerUp(element, { clientX: to, clientY: 100, pointerType });
    fireEvent.click(element, { clientX: to, clientY: 100, detail: 1 });
  };
  return { onNewEvent, frame, click, canvas: document.querySelector(".timeline-canvas")! };
}

describe("the time columns", () => {
  it("are closed at first, and opened and closed by their button", async () => {
    setup();
    const user = userEvent.setup();
    expect(shown()).toEqual([]);
    expect(handle()).toHaveAttribute("aria-expanded", "false");
    handle().focus();
    await user.keyboard("{Enter}");
    expect(handle()).toHaveAttribute("aria-expanded", "true");
    expect(handle()).toHaveFocus();
    expect(shown()).toEqual(["time", "day", "month"]);
    // They take the place of the gridlines' labels, not of the date as text.
    expect(screen.queryByTestId("timeline-labels")).toBeNull();
    expect(screen.getByTestId("day-in-view")).toHaveTextContent(/Earliest day in view: .+ In the middle: .+/);
    await user.keyboard(" ");
    expect(shown()).toEqual([]);
    expect(screen.getByTestId("timeline-labels")).toBeInTheDocument();
  });

  it("open with a mouse click near the right edge, instead of starting an event there", () => {
    const { onNewEvent, canvas, click } = setup();
    click(canvas, 500);
    expect(onNewEvent).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual([]);
    click(canvas, 590, "mouse", 560);
    expect(shown()).toEqual([]);
    click(canvas, 590);
    expect(shown()).toHaveLength(3);
    expect(onNewEvent).toHaveBeenCalledTimes(1);
  });

  it("open from beside the events too", () => {
    const { frame, click } = setup();
    click(frame, 540);
    expect(shown()).toEqual([]);
    click(frame, 570);
    expect(shown()).toHaveLength(3);
  });

  it("leave a finger near the edge to start an event", () => {
    const { onNewEvent, canvas, frame, click } = setup();
    click(canvas, 590, "touch");
    expect(onNewEvent).toHaveBeenCalledTimes(1);
    click(frame, 590, "touch");
    expect(shown()).toEqual([]);
  });

  it("show their handle when the mouse comes near", () => {
    const { frame } = setup();
    fireEvent.pointerMove(frame, { clientX: 500, pointerType: "mouse" });
    expect(handle()).not.toHaveClass("time-handle-full");
    fireEvent.pointerMove(frame, { clientX: 570, pointerType: "mouse" });
    expect(handle()).toHaveClass("time-handle-full");
    fireEvent.pointerLeave(frame);
    expect(handle()).not.toHaveClass("time-handle-full");
  });

  it("have the middle of the view in the middle, and change with the zoom", async () => {
    setup();
    const user = userEvent.setup();
    await user.click(handle());
    const middle = (column: string) =>
      document.querySelector(`[data-column=${column}] .time-column-middle`)?.textContent;
    const now = new Date();
    const text = (options: Intl.DateTimeFormatOptions) => now.toLocaleDateString(undefined, options);
    expect(middle("day")).toBe(text({ day: "numeric" }) + text({ weekday: "short" }));
    expect(middle("month")).toBe(text({ month: "short" }) + text({ year: "numeric" }));
    const seen = new Set<string>();
    for (let i = 0; i < 14; i++) {
      seen.add(shown().join());
      // Something always says what the lines mark, once.
      expect(screen.queryAllByTestId("timeline-labels")).toHaveLength(shown().includes("time") ? 0 : 1);
      expect(screen.getAllByTestId("day-in-view")).toHaveLength(1);
      fireEvent.wheel(document.querySelector(".timeline-canvas")!, { deltaY: 400 });
    }
    expect([...seen]).toEqual(["time,day,month", "day,month", "month", "year"]);
    expect(middle("year")).toBe(text({ year: "numeric" }));
  });
});

describe("moving the timeline with them", () => {
  const column = (name: string) => screen.getByRole("spinbutton", { name });
  const day = () => column("Day").getAttribute("aria-valuetext")!;
  const named = (days: number, months = 0) => {
    const date = new Date();
    date.setHours(12);
    date.setMonth(date.getMonth() + months, date.getDate() + days);
    return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  };
  /** How far apart the days are drawn. It follows the size of the text, which
   * differs between versions of jsdom. */
  const rowPx = () => {
    const [a, b] = [...document.querySelectorAll<HTMLElement>("[data-column=day] .time-column-value")].map((value) => parseFloat(value.style.top));
    expect(b! - a!).toBeGreaterThan(10);
    return b! - a!;
  };
  async function opened(layout?: string) {
    const result = setup();
    const user = userEvent.setup();
    if (layout) {
      await user.click(screen.getByRole("button", { name: "Layout options" }));
      await user.selectOptions(screen.getByLabelText(/^layout$/i), layout);
    }
    await user.click(handle());
    return { ...result, user };
  }

  it("says what each is, and what it is at", async () => {
    await opened();
    expect(screen.getAllByRole("spinbutton").map((c) => c.getAttribute("aria-label"))).toEqual(["Time", "Day", "Month"]);
    expect(day()).toBe(named(0));
    expect(column("Day")).toHaveAttribute("aria-valuenow", String(new Date().getDate()));
  });

  it.each([
    ["vertical:forward", "{ArrowDown}", "{ArrowUp}"],
    ["vertical:reverse", "{ArrowUp}", "{ArrowDown}"],
  ])("changes by one with the arrow keys, to the value on that side (%s)", async (layout, later, earlier) => {
    const { user } = await opened(layout);
    column("Day").focus();
    await user.keyboard(later);
    expect(day()).toBe(named(1));
    await user.keyboard(earlier + earlier);
    expect(day()).toBe(named(-1));
    expect(column("Day")).toHaveFocus();
    column("Month").focus();
    const before = column("Month").getAttribute("aria-valuetext");
    await user.keyboard(later);
    expect(column("Month").getAttribute("aria-valuetext")).not.toBe(before);
    column("Time").focus();
    const time = column("Time").getAttribute("aria-valuetext");
    await user.keyboard(later);
    expect(column("Time").getAttribute("aria-valuetext")).not.toBe(time);
  });

  it("goes to a value that is clicked, also an unsteady click, and keeps the zoom", async () => {
    await opened();
    const scale = document.querySelector(".timeline-scale")!.textContent;
    // The view is 320px high, with today in the middle and the day after below.
    const press = (y: number) => {
      fireEvent.pointerDown(column("Day"), { clientX: 5, clientY: y });
      fireEvent.pointerMove(column("Day"), { clientX: 5, clientY: y + 2, buttons: 1 });
      fireEvent.pointerUp(column("Day"), { clientX: 5, clientY: y + 2 });
      fireEvent.click(column("Day"), { clientX: 5, clientY: y + 2 });
    };
    press(160 + rowPx());
    // The view begins with it, so its noon is in the middle.
    expect(day()).toBe(named(1));
    expect(screen.getByTestId("day-in-view")).toHaveTextContent(`Earliest day in view: ${named(1)}`);
    expect(document.querySelector(".timeline-scale")!.textContent).toBe(scale);
  });

  it("moves along with a drag, stops with it, and isn't a click then", async () => {
    const { onNewEvent } = await opened();
    const at = (type: "pointerDown" | "pointerMove" | "pointerUp" | "click", clientY: number, timeStamp: number, buttons = 1) => {
      const event = createEvent[type](column("Day"), { clientX: 5, clientY, buttons });
      Object.defineProperty(event, "timeStamp", { value: timeStamp });
      fireEvent(column("Day"), event);
    };
    const quarter = rowPx() / 4;
    at("pointerDown", 160, 1000);
    // Two rows up in 8 steps of 50 ms: two days later, within the limit.
    for (let i = 1; i <= 8; i++) at("pointerMove", 160 - i * quarter, 1000 + i * 50);
    expect(day()).toBe(named(2));
    // Far too fast: no more than 0.7 of a day.
    at("pointerMove", -2000, 1500);
    expect([named(2), named(3)]).toContain(day());
    const stopped = day();
    at("pointerUp", -2000, 1510);
    at("click", -2000, 1510);
    // The mouse goes on without its button.
    at("pointerMove", -3000, 1600, 0);
    expect(day()).toBe(stopped);
    // Also when letting go wasn't heard of.
    at("pointerDown", 160, 2000);
    at("pointerMove", 100, 2100, 0);
    at("pointerMove", 40, 2200);
    expect(day()).toBe(stopped);
    expect(onNewEvent).not.toHaveBeenCalled();
  });

  it("passes focus on when its column goes", async () => {
    const { user } = await opened();
    const zoomOut = () => fireEvent.wheel(document.querySelector(".timeline-canvas")!, { deltaY: 400 });
    column("Time").focus();
    for (let i = 0; i < 4 && screen.queryByRole("spinbutton", { name: "Time" }); i++) zoomOut();
    expect(column("Day")).toHaveFocus();
    for (let i = 0; i < 12 && !screen.queryByRole("spinbutton", { name: "Year" }); i++) zoomOut();
    expect(column("Year")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(column("Year")).toHaveAttribute("aria-valuenow", String(new Date().getFullYear() + 1));
  });
});

describe("in a horizontal layout", () => {
  withHorizontalLayout();
  it("aren't there yet", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Time columns" })).toBeNull();
  });
});
