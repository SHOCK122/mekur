import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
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

describe("in a horizontal layout", () => {
  withHorizontalLayout();
  it("aren't there yet", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Time columns" })).toBeNull();
  });
});
