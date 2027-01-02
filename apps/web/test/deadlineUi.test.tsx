import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEditPanel } from "../src/components/EventEditPanel.js";
import { NewEventForm } from "../src/components/NewEventForm.js";
import { Schedule } from "../src/components/Schedule.js";
import { Timeline } from "../src/components/Timeline.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { dueAt, timelineItems } from "../src/lib/deadline.js";
import { createEvent, listEvents, type DecryptedEvent } from "../src/lib/events.js";
import { clearKeyringCache } from "../src/lib/keyring.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";
import { withHorizontalLayout } from "./horizontalLayout.js";

const local = (value: string) => new Date(value).toISOString();
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const DATE = "Due date";
/** Opens the part of the form with the deadline. */
const unfold = () => fireEvent.click(screen.getByRole("button", { name: /^Deadline/ }));
const TIME = "Due time (optional)";

/** So that the end of today is in view. */
const inTheAfternoon = () => void vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 14, 14) });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("setting it on something new", () => {
  function form() {
    const onCreate = vi.fn().mockResolvedValue(true);
    render(<NewEventForm onCreate={onCreate} nextRank={() => "a"} />);
    type("Event title", "Card");
    return onCreate;
  }

  it("takes a date, with a time only if one is given, for goals and events", async () => {
    const onCreate = form();
    expect(screen.queryByLabelText(DATE)).toBeNull();
    unfold();
    expect(screen.queryByLabelText(TIME)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /^No time/ }));
    type(DATE, "2027-01-14");
    expect(screen.getByLabelText(DATE)).toHaveAccessibleDescription(/^Due by .*14.*, at the end of the day\.$/);
    fireEvent.click(screen.getByRole("button", { name: "Add goal" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ title: "Card", deadline: "2027-01-14", rank: "a" }));
    // Not kept for the next one.
    await waitFor(() => expect(screen.getByLabelText(DATE)).toHaveValue(""));

    type("Event title", "Paper");
    type(DATE, "2027-01-14");
    type(TIME, "17:00");
    fireEvent.click(screen.getByRole("button", { name: "Add event" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(2));
    expect(onCreate.mock.calls[1]![0]).toMatchObject({ title: "Paper", deadline: local("2027-01-14T17:00") });
  });
});

describe("the edit panel", () => {
  function edit(more: Partial<DecryptedEvent>) {
    const onSave = vi.fn().mockResolvedValue(true);
    const event = { id: "e", title: "Card", canEdit: true, ...more };
    const rest = { onDelete: vi.fn(), onLeave: vi.fn(), onShare: vi.fn(), onClose: vi.fn(), returnFocus: vi.fn() };
    render(<EventEditPanel event={event} onSave={onSave} {...rest} />);
    if (event.canEdit) {
      const said = event.deadline ? /^Deadline: by .*14/ : event.dueAfter ? /^Deadline: 2 days after/ : /^Deadline .$/;
      expect(screen.getByRole("button", { name: /^Deadline/ })).toHaveTextContent(said);
      unfold();
    }
    return async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      return onSave.mock.calls[0]![0];
    };
  }

  it("changes only the deadline", async () => {
    const save = edit({ deadline: "2027-01-14" });
    type(TIME, "17:00");
    expect(await save()).toEqual({ deadline: local("2027-01-14T17:00") });
  });

  it("removes it when its date is cleared", async () => {
    const save = edit({ startTime: local("2027-01-04T09:00"), deadline: local("2027-01-14T17:00") });
    type(DATE, "");
    expect(screen.queryByLabelText(TIME)).toBeNull();
    const changes = await save();
    expect(changes).toStrictEqual({ deadline: undefined });
  });

  it("leaves one with seconds alone when something else is changed", async () => {
    const save = edit({ deadline: new Date(2027, 0, 14, 16, 0, 31).toISOString() });
    type("Title", "Cards");
    expect(await save()).toEqual({ title: "Cards" });
  });

  describe("of something that repeats", () => {
    const DAYS = "Due, in days after it starts";
    const tzid = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // A Monday.
    const weekly = { startTime: local("2027-01-04T09:00"), recurrence: { freq: "WEEKLY", interval: 1, tzid } } as const;

    it("is so many days after each start, with an example", async () => {
      const save = edit(weekly);
      type(DAYS, "2");
      expect(screen.getByText(/Mon.* due Wed.*6.*, at the end of the day\.$/)).toBeInTheDocument();
      type(/Due time/, "17:00");
      expect(screen.getByText(/due Wed.*6.*5:00/)).toBeInTheDocument();
      expect(await save()).toStrictEqual({ dueAfter: { days: 2, time: "17:00" } });
    });

    it("is removed by emptying it, and says what is wrong with a number that can't be", async () => {
      const save = edit({ ...weekly, dueAfter: { days: 2 } });
      type(DAYS, "400");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(screen.getByRole("alert")).toHaveTextContent("a whole number from 0 to 366 days");
      type(DAYS, "");
      expect(await save()).toStrictEqual({ dueAfter: undefined });
    });

    it("stays as far from the start when something begins to repeat", async () => {
      const save = edit({ startTime: weekly.startTime, deadline: "2027-01-14" });
      fireEvent.click(screen.getByRole("button", { name: /repeat/i }));
      expect(screen.queryByLabelText(DATE)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /^Deadline.*10 days after/ }));
      expect(screen.getByLabelText(DAYS)).toHaveValue(10);
      expect(await save()).toMatchObject({ deadline: undefined, dueAfter: { days: 10 } });
    });

    it("says in words when an occurrence is due, to someone who can only view it", () => {
      edit({ ...weekly, canEdit: false, dueAfter: { days: 2, time: "17:00" } });
      expect(screen.getByText(/^Due 2 days after, by 5:00/)).toBeInTheDocument();
    });
  });

  it("is said in words to someone who can only view it", () => {
    edit({ canEdit: false, deadline: "2027-01-14" });
    expect(screen.getByText(/^Due by .*14/)).toBeInTheDocument();
    expect(screen.queryByLabelText(DATE)).toBeNull();
  });
});

describe("on the timeline", () => {
  withHorizontalLayout();

  beforeEach(inTheAfternoon);
  const draw = (more: Partial<DecryptedEvent>, onChangeEvent = vi.fn()) => {
    const events = timelineItems([{ id: "e", title: "Card", canEdit: true, ...more }]);
    render(<Timeline events={events} onEditEvent={() => {}} onChangeEvent={onChangeEvent} />);
    return onChangeEvent;
  };
  const label = () => screen.getByRole("button", { name: /Card/ });
  const layout = (value: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Layout options" }));
    fireEvent.change(screen.getByLabelText("Layout"), { target: { value } });
  };
  const drag = (dx: number) => {
    fireEvent.pointerDown(label(), { clientX: 400, clientY: 100 });
    fireEvent.pointerMove(screen.getByLabelText("Timeline events"), { clientX: 400 + dx, clientY: 100 });
    fireEvent.pointerUp(screen.getByLabelText("Timeline events"));
  };

  it("is read as due, not as starting, in every layout", () => {
    draw({ deadline: "2027-01-14" });
    layout("horizontal:forward");
    for (const value of ["horizontal:reverse", "vertical:forward", "vertical:reverse", "horizontal:forward"]) {
      fireEvent.change(screen.getByLabelText("Layout"), { target: { value } });
      expect(label()).toHaveAccessibleName(/^Due: ?Card$/);
      expect(label()).toHaveAccessibleDescription(/moves the deadline later or earlier/);
      expect(label()).not.toHaveAccessibleDescription(/start|moment/i);
      expect(label().querySelector(".due-mark")).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("stays there once overdue", () => {
    draw({ deadline: local("2027-01-14T08:00") });
    expect(label()).toBeInTheDocument();
  });

  it("moves by days with the arrow keys when it has no time, and Undo puts it back", async () => {
    const onChange = draw({ deadline: "2027-01-14" });
    act(() => label().focus());
    fireEvent.keyDown(label(), { key: "ArrowRight" });
    expect(screen.getByTestId("timeline-announcer")).toHaveTextContent(/^Card is now due \w+, Jan 15\.$/);
    fireEvent.keyDown(label(), { key: "ArrowRight" });
    fireEvent.blur(label());
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("e", { deadline: "2027-01-16" }));
  });

  it("moves in small steps with the arrow keys when it has a time", async () => {
    const onChange = draw({ deadline: local("2027-01-14T17:00") });
    act(() => label().focus());
    fireEvent.keyDown(label(), { key: "ArrowLeft" });
    expect(screen.getByTestId("timeline-announcer")).toHaveTextContent(/^Card is now due .*4:45/);
    fireEvent.blur(label());
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("e", { deadline: local("2027-01-14T16:45") }));
  });

  it("has no start or end to change", () => {
    const onChange = draw({ deadline: "2027-01-14" });
    fireEvent.keyDown(label(), { key: "ArrowRight", shiftKey: true });
    expect(screen.getByTestId("timeline-announcer")).toHaveTextContent("Card is a deadline and has no start or end.");
    fireEvent.keyDown(label(), { key: "ArrowRight", shiftKey: true, altKey: true });
    fireEvent.blur(label());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("dragged, goes to the end of a day, or stays when that is the same one", async () => {
    // 100px of an 800px day is three hours.
    const onChange = draw({ deadline: "2027-01-14" });
    drag(300);
    expect(onChange).not.toHaveBeenCalled();
    drag(-500);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("e", { deadline: "2027-01-13" }));
  });

  it("dragged with a time, keeps one", async () => {
    const onChange = draw({ deadline: local("2027-01-14T17:00") });
    drag(100);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("e", { deadline: local("2027-01-14T20:00") }));
  });
});

describe("in the schedule", () => {
  withHorizontalLayout();

  beforeEach(inTheAfternoon);
  let session: Session;
  function Harness() {
    return <Schedule session={session} data={useEvents(session)} />;
  }
  async function open(...contents: Parameters<typeof createEvent>[1][]) {
    clearKeyringCache();
    session = testSession();
    saveSession(session);
    const server = keyringServer(session);
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => server.fetch(url, init));
    for (const content of contents) await createEvent(session, content);
    render(<Harness />);
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  }
  const onTimeline = () => within(screen.getByRole("region", { name: "Timeline" })).queryByRole("button", { name: /Card/ });
  const goal = () => within(screen.getByRole("list", { name: "Goals" })).getByRole("button", { name: /^Card/ });
  const form = () => within(screen.getByRole("form", { name: "New event" }));
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  it("one far off is added to the goals and the timeline, and Show goes to it there", async () => {
    await open();
    fireEvent.change(form().getByLabelText("Event title"), { target: { value: "Card" } });
    fireEvent.click(form().getByRole("checkbox", { name: /^No time/ }));
    unfold();
    fireEvent.change(form().getByLabelText(DATE), { target: { value: "2031-01-14" } });
    fireEvent.click(form().getByRole("button", { name: "Add goal" }));
    expect(await form().findByText(/^Added, due by .*14.*2031$/)).toHaveAttribute("role", "status");
    expect(goal()).toHaveAccessibleName(/^Card, ?by .*14.*2031$/);
    expect(onTimeline()).toBeNull();
    fireEvent.click(form().getByRole("button", { name: "Show" }));
    expect(onTimeline()).toHaveFocus();
    expect(onTimeline()).toHaveAccessibleName(/^Due: ?Card$/);
  });

  it("moved on the timeline and undone, it is saved as a date both times", async () => {
    await open({ title: "Card", deadline: today() });
    const stored = async () => (await listEvents(session)).events.map(({ startTime, deadline }) => ({ startTime, deadline }));
    const tomorrow = new Date(dueAt(today()).getTime() + 120_000);
    fireEvent.keyDown(onTimeline()!, { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("button", { name: /^Zoom in/ }));
    await waitFor(async () => expect((await stored())[0]!.deadline).not.toBe(today()), { timeout: 3000 });
    const [moved] = await stored();
    expect(moved!.startTime).toBeUndefined();
    expect(new Date(`${moved!.deadline}T12:00`).toDateString()).toBe(tomorrow.toDateString());
    fireEvent.click(await screen.findByRole("button", { name: "Undo change to Card" }));
    await waitFor(async () => expect(await stored()).toEqual([{ startTime: undefined, deadline: today() }]));
  });

  it("says where it went when a goal gets a deadline, and when it loses it", async () => {
    await open({ title: "Card" });
    expect(onTimeline()).toBeNull();
    fireEvent.click(goal());
    const panel = () => within(screen.getByRole("dialog", { name: "Edit Card" }));
    fireEvent.click(panel().getByRole("button", { name: /^Deadline/ }));
    fireEvent.change(panel().getByLabelText(DATE), { target: { value: today() } });
    fireEvent.click(panel().getByRole("button", { name: "Save" }));
    expect(await form().findByText(/^Now on the timeline, due by /)).toBeInTheDocument();
    expect(onTimeline()).toBeInTheDocument();
    // Due today, so it is with what is on today.
    const row = within(screen.getByRole("list", { name: /^Today/ })).getByRole("button", { name: /^Card/ });
    expect(row).toHaveAccessibleName(/^Card, ?by today$/);
    expect(screen.queryByRole("list", { name: "Goals" })).toBeNull();
    fireEvent.click(row);
    fireEvent.click(panel().getByRole("button", { name: /^Deadline/ }));
    fireEvent.change(panel().getByLabelText(DATE), { target: { value: "" } });
    fireEvent.click(panel().getByRole("button", { name: "Save" }));
    expect(await form().findByText("No longer on the timeline, still one of your goals")).toBeInTheDocument();
    expect(onTimeline()).toBeNull();
    expect(goal()).toHaveAccessibleName("Card");
  });

  it("shows a deadline next to the time of what is on today", async () => {
    await open({ title: "Card", startTime: new Date().toISOString(), deadline: "2031-01-14" });
    const row = within(screen.getByRole("list", { name: /^Today/ })).getByRole("button", { name: /, ?Card/ });
    expect(row).toHaveAccessibleName(/, ?Card, ?by .*14.*2031$/);
    // At its start, not at its deadline.
    expect(onTimeline()).toHaveAccessibleName(/^Card ?, due by .*14.*2031$/);
  });

  it("is overdue from the minute it was due, with a symbol and in words", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date(2027, 0, 14, 16, 58, 30) });
    await open({ title: "Card", deadline: local("2027-01-14T17:00") });
    const row = () => within(screen.getByRole("list", { name: /^Today/ })).getByRole("button", { name: /^Card/ });
    expect(row()).toHaveAccessibleName(/^Card, ?by today, 5:00\sPM$/);
    expect(document.querySelector(".overdue-mark")).toBeNull();
    act(() => void vi.advanceTimersByTime(90_000));
    expect(row()).toHaveAccessibleName(/^Card, ?Overdue: .*14.*5:00\sPM$/);
    expect(row().querySelector(".overdue-mark")).toBeInTheDocument();
  });

  it("isn't due any more once it is done", async () => {
    await open({ title: "Card", deadline: today() });
    fireEvent.click(screen.getByRole("checkbox", { name: "Done: Card" }));
    fireEvent.click(await screen.findByRole("button", { name: /Done \(1\)/ }));
    const done = within(screen.getByRole("list", { name: "Done" })).getByRole("button", { name: /Card/ });
    expect(done).toHaveAccessibleName("Card");
    expect(onTimeline()).toHaveAccessibleName(/Done:.*Card/);
  });
});

