import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  it("says how many don't fit, and makes room for one that gets focus", async () => {
    // 320px has room for 12 names of 25.6px.
    const ids = Array.from({ length: 15 }, (_, i) => String.fromCharCode(97 + i));
    const { user } = await setup(ids.map((id, i) => event(id, i * 10, i * 10 + 5)));
    expect(screen.getByTestId("names-left-out")).toHaveTextContent("3 names don't fit. Zoom in to see them.");
    const leftOut = () => [...document.querySelectorAll(".timeline-name-left-out")].map((n) => n.textContent);
    expect(leftOut()).toEqual(["Event a", "Event b", "Event c"]);
    name("a").focus();
    await waitFor(() => expect(leftOut()).toEqual(["Event b", "Event c", "Event d"]));
    expect(name("a")).toHaveFocus();
    await user.tab();
    await waitFor(() => expect(leftOut()).toEqual(["Event a", "Event c", "Event d"]));
    expect(name("b")).toHaveFocus();
  });
});
