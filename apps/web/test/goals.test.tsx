import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEditPanel } from "../src/components/EventEditPanel.js";
import { NewEventForm } from "../src/components/NewEventForm.js";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { createEvent, listEvents, type DecryptedEvent } from "../src/lib/events.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { clearKeyringCache } from "../src/lib/keyring.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

const local = (value: string) => new Date(value).toISOString();
const noTime = () => screen.getByRole("checkbox", { name: /^No time/ });
const repeat = { freq: "DAILY" as const, interval: 1 };

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("adding without a time", () => {
  function form() {
    const onCreate = vi.fn().mockResolvedValue(true);
    render(<NewEventForm onCreate={onCreate} nextRank={() => "a"} />);
    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Learn Spanish" } });
    return onCreate;
  }

  it("is a choice, and the button says which it will be", async () => {
    const onCreate = form();
    expect(noTime()).not.toBeChecked();
    fireEvent.click(noTime());
    expect(screen.queryByLabelText("Start time")).toBeNull();
    expect(screen.queryByRole("button", { name: /repeat/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add goal" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ title: "Learn Spanish", rank: "a" }));
    // The next one starts now again.
    await waitFor(() => expect(screen.getByRole("button", { name: "Add event" })).toBeInTheDocument());
    expect(noTime()).not.toBeChecked();
  });

  it("says when an end or a repeat won't be saved, and keeps them when changing back", () => {
    form();
    const end = "2099-01-05T10:00";
    fireEvent.change(screen.getByLabelText("End time (optional)"), { target: { value: end } });
    fireEvent.click(noTime());
    expect(screen.getByText(/won’t be saved/)).toBeInTheDocument();
    fireEvent.click(noTime());
    expect(screen.queryByText(/won’t be saved/)).toBeNull();
    expect(screen.getByLabelText("End time (optional)")).toHaveValue(end);
  });

  it("says that with an empty start it starts now", () => {
    form();
    expect(screen.queryByText(/it starts now/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Start time"), { target: { value: "" } });
    expect(screen.getByText(/it starts now/)).toBeInTheDocument();
  });
});

describe("the edit panel", () => {
  function edit(more: Partial<DecryptedEvent>, occurrence?: Date) {
    const onSave = vi.fn().mockResolvedValue(true);
    const event = { id: "e", title: "Spanish", canEdit: true, ...more };
    const rest = { onDelete: vi.fn(), onLeave: vi.fn(), onShare: vi.fn(), onClose: vi.fn(), returnFocus: vi.fn() };
    render(<EventEditPanel event={event} occurrence={occurrence} onSave={onSave} {...rest} />);
    const save = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      return onSave.mock.calls[0]![0];
    };
    return { onSave, save };
  }
  const start = local("2027-01-04T09:00");
  const series = {
    startTime: start,
    endTime: local("2027-01-04T10:00"),
    recurrence: repeat,
    skippedOccurrences: [local("2027-01-05T09:00"), local("2027-01-06T09:00")],
    occurrenceOverrides: [{ occurrence: local("2027-01-07T09:00"), startTime: local("2027-01-07T11:00") }],
  };

  it("removing the start says what goes with it, and removes that", async () => {
    const { save } = edit(series);
    fireEvent.click(noTime());
    expect(
      screen.getByText("Saving removes its start, end, repeat, 2 skipped dates, and 1 moved date.")
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Starts/)).toBeNull();
    const changes = await save();
    expect(Object.keys(changes).sort()).toEqual(
      ["endTime", "occurrenceOverrides", "recurrence", "skippedOccurrences", "startTime"]
    );
    expect(Object.values(changes).every((value) => value === undefined)).toBe(true);
  });

  it("changing one's mind changes nothing", () => {
    const { onSave } = edit(series);
    fireEvent.click(noTime());
    fireEvent.click(noTime());
    expect(screen.queryByText(/^Saving/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("isn't offered for only one occurrence", () => {
    edit(series, new Date(start));
    fireEvent.click(screen.getByRole("radio", { name: /^Only this one/ }));
    expect(screen.queryByRole("checkbox", { name: /^No time/ })).toBeNull();
  });

  it("a goal opens without a time, and its title can be changed", async () => {
    const { save } = edit({});
    expect(noTime()).toBeChecked();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Learn it" } });
    expect(await save()).toEqual({ title: "Learn it" });
  });

  it("a goal can get a start, with an end and a repeat", async () => {
    const { save } = edit({});
    fireEvent.click(noTime());
    expect(screen.getByText(/puts it on the timeline/)).toBeInTheDocument();
    expect(screen.getByLabelText("Starts")).not.toHaveValue("");
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2027-01-04T09:00" } });
    fireEvent.change(screen.getByLabelText(/^Ends/), { target: { value: "2027-01-04T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: /repeat/i }));
    const changes = await save();
    expect(changes).toMatchObject({ startTime: start, endTime: local("2027-01-04T10:00"), recurrence: { interval: 1 } });
  });

  it("a new title can be saved when another device removed the start meanwhile", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const rest = { onSave, onDelete: vi.fn(), onLeave: vi.fn(), onShare: vi.fn(), onClose: vi.fn(), returnFocus: vi.fn() };
    const event = { id: "e", title: "Spanish", canEdit: true };
    const { rerender } = render(<EventEditPanel event={{ ...event, startTime: start }} {...rest} />);
    rerender(<EventEditPanel event={event} {...rest} />);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Learn it" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0]).toEqual({ title: "Learn it" });
  });

  it("an empty start isn't taken for no time", () => {
    const { onSave } = edit(series);
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a start, or “No time”.");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("someone who can only view it sees that it has no time", () => {
    edit({ canEdit: false });
    expect(screen.getByText("No time")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /^No time/ })).toBeNull();
  });
});

describe("in the schedule", () => {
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
  const goals = () => screen.queryByRole("list", { name: "Goals" });
  const timeline = () => within(screen.getByRole("region", { name: "Timeline" }));
  const form = () => within(screen.getByRole("form", { name: "New event" }));

  it("adds a goal: listed, not on the timeline, announced, and Show goes there", async () => {
    await open();
    fireEvent.change(form().getByLabelText("Event title"), { target: { value: "Learn Spanish" } });
    fireEvent.click(noTime());
    fireEvent.click(screen.getByRole("button", { name: "Add goal" }));
    expect(await form().findByText("Added to your goals")).toHaveAttribute("role", "status");
    const row = within(goals()!).getByRole("button", { name: "Learn Spanish" });
    expect(timeline().queryByText("Learn Spanish")).toBeNull();
    expect(screen.queryByRole("region", { name: /on the timeline/i })).toBeNull();
    fireEvent.click(form().getByRole("button", { name: "Show" }));
    expect(row).toHaveFocus();
    expect(form().queryByText("Added to your goals")).toBeNull();
    expect((await listEvents(session)).events).toMatchObject([{ title: "Learn Spanish" }]);
  });

  it("an event that loses its start goes to the goals, and back", async () => {
    await open({ title: "Spanish", startTime: new Date().toISOString() });
    fireEvent.click(within(screen.getByRole("list", { name: /^Today/ })).getByRole("button", { name: /, .*Spanish/ }));
    fireEvent.click(noTimeInPanel());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await form().findByText("Now one of your goals")).toBeInTheDocument();
    const row = within(goals()!).getByRole("button", { name: "Spanish" });
    await waitFor(() => expect(row).toHaveFocus());
    expect(timeline().queryByText("Spanish")).toBeNull();
    expect((await listEvents(session)).events[0]).not.toHaveProperty("startTime");

    fireEvent.click(row);
    fireEvent.click(noTimeInPanel());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await form().findByText(/^Now on the timeline, /)).toBeInTheDocument();
    expect(goals()).toBeNull();
    expect(timeline().getAllByText("Spanish").length).toBeGreaterThan(0);
  });

  const noTimeInPanel = () => within(screen.getByRole("dialog")).getByRole("checkbox", { name: /^No time/ });
});
