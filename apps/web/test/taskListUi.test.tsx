import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schedule } from "../src/components/Schedule.js";
import { TaskList } from "../src/components/TaskList.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { STILL_MS } from "../src/hooks/useSteadyOrder.js";
import { useToday } from "../src/hooks/useToday.js";
import type { DecryptedEvent } from "../src/lib/events.js";
import type { Session } from "../src/lib/session.js";
import { goalRows, taskRows } from "../src/lib/taskList.js";
import { stubCapabilityServer } from "./mockServer.js";
import { testSession } from "./testSession.js";

const at = (hour: number, minute = 0) => new Date(2027, 2, 10, hour, minute).toISOString();
const event = (id: string, startTime: string, more: object = {}) =>
  ({ id, title: `Event ${id}`, startTime, canEdit: true, ...more }) as DecryptedEvent;
const row = (id: string) => screen.getByRole("button", { name: new RegExp(`Event ${id}$`) });
const titles = () => screen.queryAllByRole("listitem").map((li) => li.textContent!.split(", ")[1]);

function List({ events, onOpen = () => {} }: { events: DecryptedEvent[]; onOpen?: (id: string) => void }) {
  const day = useToday();
  return <TaskList day={day} tasks={taskRows(events, day)} goals={goalRows(events)} onOpen={({ eventId }) => onOpen(eventId)} />;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the task list", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"], now: new Date(2027, 2, 10, 12) });
  });
  const abc = [event("a", at(9)), event("b", at(10)), event("c", at(11))];

  const goal = (id: string, rank: string) => event(id, undefined as never, { rank });

  it("has the goals after today's tasks, in the same Tab stop", () => {
    const onOpen = vi.fn();
    render(<List events={[goal("y", "b"), abc[0]!, goal("x", "a")]} onOpen={onOpen} />);
    const goals = screen.getByRole("list", { name: "Goals" });
    expect(within(goals).getAllByRole("button").map((b) => b.textContent)).toEqual(["Event x", "Event y"]);
    expect(within(screen.getByRole("list", { name: /^Today/ })).getAllByRole("button")).toHaveLength(1);
    expect(screen.getAllByRole("button").filter((b) => b.tabIndex === 0)).toHaveLength(1);
    row("a").focus();
    fireEvent.keyDown(row("a"), { key: "ArrowDown" });
    expect(row("x")).toHaveFocus();
    fireEvent.keyDown(row("x"), { key: "End" });
    expect(row("y")).toHaveFocus();
    fireEvent.click(row("y"));
    expect(onOpen).toHaveBeenCalledWith("y");
  });

  it("shows goals on a day with nothing on, and keeps focus when one gets a start", () => {
    const { rerender } = render(<List events={[goal("x", "a"), goal("y", "b")]} />);
    expect(screen.getByText("Nothing on today.")).toBeInTheDocument();
    row("y").focus();
    rerender(<List events={[goal("x", "a"), event("y", at(9))]} />);
    expect(row("y")).toHaveFocus();
    expect(screen.queryByText("Nothing on today.")).toBeNull();
  });

  it("is one Tab stop, with the arrow keys, Home and End inside", async () => {
    // userEvent waits with setTimeout.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 2, 10, 12) });
    const user = userEvent.setup({ advanceTimers: () => {} });
    const onOpen = vi.fn();
    render(
      <>
        <List events={abc} onOpen={onOpen} />
        <button>after</button>
      </>
    );
    // A row's checkbox comes just before it.
    await user.tab();
    expect(screen.getByRole("checkbox", { name: "Done: Event a" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("checkbox", { name: "Done: Event b" })).toHaveFocus();
    await user.keyboard("{Home}");
    await user.tab();
    expect(row("a")).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(row("a")).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(row("c")).toHaveFocus();
    await user.keyboard("{Home}{End}{ArrowUp}{Enter}");
    expect(row("b")).toHaveFocus();
    expect(onOpen.mock.calls).toEqual([["b"]]);
    await user.tab();
    expect(screen.getByText("after")).toHaveFocus();
    // Back to where they were.
    await user.tab({ shift: true });
    expect(row("b")).toHaveFocus();
  });

  it("keeps focus on a row that moves, and goes to its neighbour when it is gone", () => {
    const { rerender } = render(<List events={abc} />);
    act(() => row("b").focus());
    rerender(<List events={[abc[0]!, event("b", at(23)), abc[2]!, event("d", at(1))]} />);
    // Nothing moves while it is used.
    expect(titles()).toEqual(["Event d", "Event a", "Event b", "Event c"]);
    act(() => void vi.advanceTimersByTime(STILL_MS));
    expect(titles()).toEqual(["Event d", "Event a", "Event c", "Event b"]);
    expect(row("b")).toHaveFocus();
    // A whole series that moves gets other occurrences.
    const daily = (hour: number) => event("b", at(hour), { recurrence: { freq: "DAILY", interval: 1 } });
    rerender(<List events={[abc[0]!, daily(10), abc[2]!]} />);
    rerender(<List events={[abc[0]!, daily(8), abc[2]!]} />);
    expect(row("b")).toHaveFocus();
    rerender(<List events={[abc[0]!, abc[2]!, daily(10)]} />);
    rerender(<List events={[abc[0]!, abc[2]!]} />);
    expect(row("c")).toHaveFocus();
    rerender(<List events={[]} />);
    expect(screen.getByRole("region", { name: /^Today/ })).toHaveFocus();
    expect(screen.getByText("Nothing on today.")).toBeVisible();
  });

  it("keeps its order for a mouse or a finger that is on it, until they go elsewhere", () => {
    const { rerender } = render(
      <>
        <List events={abc} />
        <button>after</button>
      </>
    );
    const draw = (hour: number) =>
      rerender(
        <>
          <List events={[event("a", at(hour)), abc[1]!, abc[2]!]} />
          <button>after</button>
        </>
      );
    const rows = document.querySelector(".task-list-rows")!;
    fireEvent.pointerMove(rows, { pointerType: "mouse" });
    draw(23);
    expect(titles()).toEqual(["Event a", "Event b", "Event c"]);
    fireEvent.pointerLeave(rows, { pointerType: "mouse" });
    expect(titles()).toEqual(["Event b", "Event c", "Event a"]);

    // A finger leaves each time it is lifted.
    fireEvent.scroll(rows);
    draw(9);
    fireEvent.pointerLeave(rows, { pointerType: "touch" });
    expect(titles()).toEqual(["Event b", "Event c", "Event a"]);
    act(() => void vi.advanceTimersByTime(STILL_MS));
    expect(titles()).toEqual(["Event a", "Event b", "Event c"]);

    act(() => row("b").focus());
    draw(23);
    expect(titles()).toEqual(["Event a", "Event b", "Event c"]);
    act(() => screen.getByText("after").focus());
    expect(titles()).toEqual(["Event b", "Event c", "Event a"]);
    expect(screen.getByText("after")).toHaveFocus();
  });

  it("names an item without a title, or with a blank one", () => {
    render(<List events={[event("a", at(9), { title: undefined }), event("b", at(10), { title: "  " })]} />);
    expect(titles()).toEqual(["Untitled event", "Untitled event"]);
  });

  it("doesn't take focus when it is elsewhere", () => {
    const { rerender } = render(<List events={abc} />);
    act(() => row("b").focus());
    act(() => row("b").blur());
    rerender(<List events={[abc[0]!]} />);
    expect(document.body).toHaveFocus();
  });

  it("moves on at midnight", () => {
    vi.setSystemTime(new Date(2027, 2, 10, 23, 59, 58));
    render(<List events={[...abc, event("next", new Date(2027, 2, 11, 7).toISOString())]} />);
    expect(titles()).toHaveLength(3);
    act(() => void vi.advanceTimersByTime(1000));
    expect(titles()).toHaveLength(3);
    act(() => void vi.advanceTimersByTime(1000));
    expect(titles()).toEqual(["Event next"]);
    expect(screen.getByRole("region", { name: /11/ })).toBeInTheDocument();
  });
});

describe("the task list in the schedule", () => {
  let session: Session;
  beforeEach(() => {
    localStorage.clear();
    session = testSession();
  });
  const Harness = () => <Schedule session={session} data={useEvents(session)} />;
  const today = (hour: number) => new Date(new Date().setHours(hour, 0, 0, 0)).toISOString();
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const list = () => within(screen.getByRole("region", { name: /^Today/ }));

  it("opens the occurrence that was chosen, and goes back to its row", async () => {
    const tzid = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const yesterday = new Date(new Date().setHours(9, 0, 0, 0) - 24 * 3_600_000);
    stubCapabilityServer(session, [
      { id: id(1), content: { title: "Pills", startTime: yesterday.toISOString(), recurrence: { freq: "DAILY", interval: 1, tzid, extraTimes: ["21:00"] } } },
    ]);
    const user = userEvent.setup();
    render(<Harness />);
    await waitFor(() => expect(list().getAllByRole("button", { name: /^(?!Arrange )/ })).toHaveLength(2));
    await user.click(list().getAllByRole("button", { name: /^(?!Arrange )/ })[1]!);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(list().getAllByRole("button", { name: /^(?!Arrange )/ })[1]).toHaveFocus());
  });

  it("goes to the next row when the opened one is deleted", async () => {
    stubCapabilityServer(session, [
      { id: id(1), content: { title: "One", startTime: today(8) } },
      { id: id(2), content: { title: "Two", startTime: today(9) } },
    ]);
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: /, ?One$/ }));
    await user.click(screen.getByRole("button", { name: /^delete$/i }));
    await waitFor(() => expect(list().queryByRole("button", { name: /^(?!Arrange ).*One$/ })).toBeNull());
    expect(list().getByRole("button", { name: /^(?!Arrange ).*Two$/ })).toHaveFocus();
  });

  it("shows a new event at once", async () => {
    stubCapabilityServer(session);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText(/no events yet/i);
    await user.type(screen.getByLabelText(/event title/i), "Gym");
    fireEvent.click(screen.getByRole("button", { name: /add event/i }));
    expect(await list().findByRole("button", { name: /^(?!Arrange ).*Gym$/ })).toBeInTheDocument();
  });
});
