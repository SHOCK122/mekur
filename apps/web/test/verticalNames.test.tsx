import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Timeline } from "../src/components/Timeline.js";
import type { DecryptedEvent } from "../src/lib/events.js";

const MINUTE = 60_000;
const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();
const event = (id: string, start: number, end?: number, more: object = {}) =>
  ({ id, title: `Event ${id}`, startTime: at(start), endTime: end === undefined ? undefined : at(end), canEdit: true, rank: id, ...more }) as unknown as DecryptedEvent;

async function setup(events: DecryptedEvent[], layout = "vertical:forward") {
  const onEditEvent = vi.fn();
  const onChangeEvent = vi.fn();
  const onNewEvent = vi.fn();
  const user = userEvent.setup();
  render(<Timeline events={events} onEditEvent={onEditEvent} onChangeEvent={onChangeEvent} onNewEvent={onNewEvent} />);
  await user.click(screen.getByRole("button", { name: /layout options/i }));
  await user.selectOptions(screen.getByLabelText(/^layout$/i), layout);
  const body = (id: string) => screen.getByTestId(`event-modal-${id}`);
  return { onEditEvent, onChangeEvent, onNewEvent, user, body, viewport: screen.getByLabelText("Timeline events") };
}
const name = (id: string) => screen.getByRole("button", { name: `Event ${id}` });
// jsdom has no layout, so the view is 320px high and shows a day.
const drag = (element: Element, viewport: Element, by: number, x = 10) => {
  fireEvent.pointerDown(element, { clientX: x, clientY: 100 });
  fireEvent.pointerMove(viewport, { clientX: x, clientY: 100 + by });
  fireEvent.pointerUp(viewport);
  fireEvent.click(element, { detail: 1 });
};

describe("names beside a vertical timeline", () => {
  it("are in one place, one per series, in the page's own order", async () => {
    const daily = { recurrence: { freq: "DAILY", interval: 1 } };
    await setup([event("b", 60, 90), event("a", -60, -30, daily), event("c", -2000, 400)]);
    const names = document.querySelectorAll(".timeline-names .event-modal-label");
    expect([...names].map((n) => n.textContent)).toEqual(["Event b", "Event a", "Event c"]);
    expect(document.querySelectorAll(".event-modal .event-modal-label")).toHaveLength(0);
    // In progress since before the view: first, against its edge.
    expect((name("c").parentElement as HTMLElement).style.transform).toBe("translateY(0px)");
  });

  it("stay inside the events in horizontal layouts, where only the name opens them", async () => {
    const { onEditEvent, body } = await setup([event("a", 60, 90)], "horizontal:reverse");
    fireEvent.click(body("a"));
    expect(onEditEvent).not.toHaveBeenCalled();
    expect(document.querySelector(".timeline-names")).toBeNull();
    expect(screen.getByTestId("event-modal-a")).toContainElement(name("a"));
  });

  it("open the event, and so does the event itself", async () => {
    const { onEditEvent, body, user } = await setup([event("a", 60, 90)]);
    await user.click(name("a"));
    fireEvent.click(body("a"), { detail: 1 });
    await waitFor(() => expect(onEditEvent).toHaveBeenCalledTimes(2));
    expect(onEditEvent.mock.calls[1]![0]).toBe("a");
    // So that closing gives focus back to something that can have it.
    expect(name("a")).toHaveFocus();
  });

  it("moves an event dragged by itself or by its name, without opening it or changing the order", async () => {
    // They overlap before and after, so each keeps its lane.
    const events = [event("a", 60, 90), event("b", -100, 700)];
    const { onEditEvent, onChangeEvent, onNewEvent, body, viewport } = await setup(events);
    // The name is far from the event's lane, where another drag would mean
    // the highest priority.
    for (const [element, x] of [[body("a"), 10], [name("a"), 500]] as const) {
      drag(element, viewport, 40, x);
      await waitFor(() => expect(onChangeEvent).toHaveBeenCalled());
      const [id, changes] = onChangeEvent.mock.calls.at(-1)!;
      expect(id).toBe("a");
      expect((changes.rank ?? "a") < "b").toBe(true);
      onChangeEvent.mockClear();
    }
    // An unsteady click is still a click.
    drag(body("a"), viewport, 3);
    await waitFor(() => expect(onEditEvent).toHaveBeenCalledTimes(1));
    expect(onChangeEvent).not.toHaveBeenCalled();
    expect(onNewEvent).not.toHaveBeenCalled();
  });

  it("doesn't let a view-only event be dragged, but opens it", async () => {
    const { onEditEvent, onChangeEvent, body, viewport } = await setup([event("a", 60, 90, { canEdit: false })]);
    drag(body("a"), viewport, 40);
    expect(onChangeEvent).not.toHaveBeenCalled();
    expect(onEditEvent).toHaveBeenCalledTimes(1);
  });
});

describe("names that don't all fit", () => {
  // 320px has room for 12 names of 25.6px.
  const many = (count = 15) =>
    Array.from({ length: count }, (_, i) => event(String.fromCharCode(97 + i), (i - 7) * 10, (i - 7) * 10 + 5));
  const current = () => document.querySelector(".timeline-names [aria-current]")?.textContent;
  const layer = () => document.querySelector(".timeline-names")!;
  const wheel = (element: Element, deltaY: number, more: object = {}) => fireEvent.wheel(element, { deltaY, ...more });
  const scale = () => document.querySelector(".timeline-scale")!.textContent;

  it("become a list, with the start nearest the middle highlighted", async () => {
    await setup(many());
    expect(screen.getByTestId("names-crowded")).toHaveTextContent("Scroll or drag them");
    expect(screen.getByRole("group", { name: "Events in time order" })).toBe(layer());
    expect(current()).toBe("Event h");
    expect(document.querySelectorAll("[aria-current]")).toHaveLength(1);
  });

  it.each([
    ["vertical:forward", 1],
    ["vertical:reverse", -1],
  ])("move by one for each turn of the wheel, and stop at the ends (%s)", async (layout, way) => {
    await setup(many(), layout);
    const before = scale();
    wheel(name("h"), 100 * way);
    expect(current()).toBe("Event i");
    wheel(layer(), -100 * way);
    wheel(layer(), -100 * way);
    expect(current()).toBe("Event g");
    for (let i = 0; i < 20; i++) wheel(layer(), 100 * way);
    expect(current()).toBe("Event o");
    for (let i = 0; i < 20; i++) wheel(layer(), -100 * way);
    expect(current()).toBe("Event a");
    expect(scale()).toBe(before);
  });

  it("highlight another name with every turn, also from between two starts", async () => {
    // Now is in the middle, just past one start or just before another.
    for (const off of [2, -2]) {
      for (const way of [1, -1]) {
        const events = many().map((e, i) => ({ ...e, startTime: at((i - 7) * 10 + off), endTime: undefined }));
        await setup(events);
        expect(current()).toBe("Event h");
        wheel(layer(), 100 * way);
        expect(current()).toBe(way > 0 ? "Event i" : "Event g");
        cleanup();
      }
    }
  });

  it("go through events that start together one by one", async () => {
    const start = at(0);
    await setup(many().map((e) => ({ ...e, startTime: start, endTime: undefined })));
    const seen = new Set([current()]);
    for (let i = 0; i < 20; i++) {
      wheel(layer(), -100);
      seen.add(current());
    }
    for (let i = 0; i < 20; i++) {
      wheel(layer(), 100);
      seen.add(current());
    }
    expect(seen.size).toBe(15);
  });

  it("leave zooming to the wheel elsewhere, to a pinch, and when they fit", async () => {
    const { viewport } = await setup(many());
    const middle = current();
    wheel(viewport, 1000);
    expect(current()).toBe(middle);
    const zoomed = scale();
    wheel(layer(), 1000, { ctrlKey: true });
    expect(scale()).not.toBe(zoomed);
  });

  it("zoom from the names when they fit", async () => {
    await setup(many(3));
    expect(screen.queryByTestId("names-crowded")).toBeNull();
    const before = scale();
    wheel(name("a"), 2000);
    expect(scale()).not.toBe(before);
  });

  it("move when dragged, without changing or opening an event", async () => {
    const { onChangeEvent, onEditEvent, onNewEvent, viewport } = await setup(many());
    drag(name("h"), viewport, -52);
    expect(current()).toBe("Event j");
    expect(onEditEvent).not.toHaveBeenCalled();
    drag(layer(), viewport, 26);
    expect(current()).toBe("Event i");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onChangeEvent).not.toHaveBeenCalled();
    expect(onEditEvent).not.toHaveBeenCalled();
    expect(onNewEvent).not.toHaveBeenCalled();
  });

  it("open the event with one click, also an unsteady one", async () => {
    const { onEditEvent, viewport } = await setup(many());
    drag(name("j"), viewport, 3);
    await waitFor(() => expect(onEditEvent).toHaveBeenCalledTimes(1));
    expect(onEditEvent.mock.calls[0]![0]).toBe("j");
    expect(name("j")).toHaveFocus();
  });

  it("highlight the one with focus, and let Tab out after the last", async () => {
    const { user } = await setup(many());
    name("h").focus();
    for (const id of "ijklmno") {
      await user.tab();
      expect(name(id)).toHaveFocus();
      expect(current()).toBe(`Event ${id}`);
    }
    await user.tab();
    expect(layer()).not.toContainElement(document.activeElement as HTMLElement);
  });

  it("give focus to the one in the middle after being moved away from the one that had it", async () => {
    await setup(Array.from({ length: 60 }, (_, i) => event(`n${i}`, i - 30)));
    document.querySelector<HTMLElement>("[aria-current]")!.focus();
    for (let i = 0; i < 25; i++) wheel(layer(), 100);
    await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-current", "true"), { timeout: 3000 });
  });

  it("start a new event from a click between them, without moving", async () => {
    const { onNewEvent, viewport } = await setup(many());
    // Between two starts.
    fireEvent.click(screen.getByRole("button", { name: "Move forward in time" }));
    const place = (name("h").parentElement as HTMLElement).style.transform;
    drag(layer(), viewport, 0);
    expect(onNewEvent).toHaveBeenCalledTimes(1);
    expect((name("h").parentElement as HTMLElement).style.transform).toBe(place);
  });

  it("keep focus and highlight on an event moved with the arrow keys", async () => {
    const { user, onChangeEvent } = await setup(many());
    name("h").focus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(name("h")).toHaveFocus();
    expect(current()).toBe("Event h");
    await waitFor(() => expect(onChangeEvent).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(onChangeEvent.mock.calls[0]![0]).toBe("h");
    expect(name("h")).toHaveFocus();
  });

  it("have one for each start of a repeating event, and keep focus while the series moves", async () => {
    const hourly = event("z", -659, -657, { recurrence: { freq: "HOURLY", interval: 1 } });
    const { user } = await setup([hourly]);
    const all = screen.getAllByRole("button", { name: "Event z" });
    expect(all.length).toBeGreaterThan(12);
    const middle = document.querySelector<HTMLElement>("[aria-current]")!;
    middle.focus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(middle);
    expect(middle).toHaveAttribute("aria-current", "true");
  });

  it("change the time of day of the one that has focus, and keep focus on it", async () => {
    // Worked out once: a minute may pass before the end.
    const [now, later] = [at(0).slice(11, 16), at(400).slice(11, 16)];
    const start = `${at(-400).slice(0, 16)}:00.000Z`;
    const often = { recurrence: { freq: "DAILY", interval: 1, tzid: "UTC", extraTimes: [now, later] } };
    const { user, onChangeEvent } = await setup([...many(), { ...event("z", 0, undefined, often), startTime: start }]);
    const ones = () => screen.getAllByRole("button", { name: "Event z" });
    const own = ones().find((one) => Math.abs(Number(one.dataset.start) - Date.now()) < 2 * MINUTE)!;
    expect(ones().indexOf(own)).toBeGreaterThan(0);
    own.focus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(own).toHaveFocus();
    expect(own).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(onChangeEvent).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const [, changes] = onChangeEvent.mock.calls[0]!;
    // Only the one in the middle moved.
    expect(changes.recurrence.extraTimes).toContain(later);
    expect(changes.recurrence.extraTimes).not.toContain(now);
    expect(changes.startTime ?? start).toBe(start);
  });

  it("keep what is in progress apart, at the edge", async () => {
    await setup([...many(), event("x", -3000, 3000)]);
    expect((name("x").parentElement as HTMLElement).style.transform).toBe("translateY(0px)");
    for (let i = 0; i < 20; i++) wheel(layer(), -100);
    expect(current()).toBe("Event a");
    expect(name("x")).not.toHaveAttribute("aria-current");
  });

  it("draw only the names near the visible part", async () => {
    await setup(Array.from({ length: 300 }, (_, i) => event(`n${i}`, i - 150)));
    expect(document.querySelectorAll(".timeline-name").length).toBeLessThan(25);
  });
});
