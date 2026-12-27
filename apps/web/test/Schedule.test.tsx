import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { decryptEnvelope } from "@schedule-app/crypto";
import type { EventContent } from "@schedule-app/shared";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import type { Session } from "../src/lib/session.js";
import { stubCapabilityServer, lastKeyringWrite, lastEventUpdate, type MockEvent } from "./mockServer.js";
import { testSession } from "./testSession.js";

let session: Session;

beforeEach(() => {
  localStorage.clear();
  session = testSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function Harness() {
  return <Schedule session={session} data={useEvents(session)} />;
}

const HOUR = 3_600_000;

describe("Schedule", () => {
  it("shows an empty state when there are no events", async () => {
    stubCapabilityServer(session);
    render(<Harness />);
    expect(await screen.findByText(/no events yet/i)).toBeInTheDocument();
  });

  it("saves 'repeat until' when creating an event", async () => {
    // Regression: the form collected an end date and silently dropped it.
    const fetchMock = stubCapabilityServer(session);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText(/no events yet/i);

    await user.type(screen.getByLabelText(/event title/i), "Gym");
    await user.click(screen.getByRole("button", { name: /repeat/i }));
    // Set the value in one go, as a date picker does: typing into a date
    // input character by character is timing-sensitive in jsdom, which
    // sanitises each partial date to "".
    fireEvent.change(screen.getByLabelText(/repeat until/i), { target: { value: "2027-01-31" } });
    await user.click(screen.getByRole("button", { name: /add event/i }));

    await waitFor(() => expect(lastKeyringWrite(fetchMock, session)).toHaveLength(1));
    const { eventKey } = lastKeyringWrite(fetchMock, session)![0] as unknown as { eventKey: string };
    const post = fetchMock.mock.calls.find((c) => c[0] === "/api/events" && c[1]?.method === "POST")!;
    const created = decryptEnvelope<EventContent>(JSON.parse(post[1].body).envelope, eventKey);
    expect(created.recurrence?.freq).toBe("DAILY");
    expect(new Date(created.recurrence!.until!).getFullYear()).toBe(2027);
    // New events get a rank up front instead of relying on render-time fallback.
    expect(created.rank).toBeTruthy();
  });

  it("'Skip this one' skips the occurrence that was opened, not the series start", async () => {
    // Regression: the edit panel passed the series' first start time, so
    // skipping from a long-running series removed an occurrence from weeks ago.
    const seriesStart = new Date(Date.now() - 10 * 24 * HOUR - HOUR);
    const events: MockEvent[] = [
      {
        id: "00000000-0000-4000-8000-0000000000da",
        content: {
          title: "Standup",
          startTime: seriesStart.toISOString(),
          endTime: new Date(seriesStart.getTime() + HOUR / 4).toISOString(),
          recurrence: { freq: "DAILY", interval: 1 },
        },
      },
    ];
    const fetchMock = stubCapabilityServer(session, events);
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(await screen.findByRole("button", { name: "Standup" }));
    await user.click(await screen.findByRole("button", { name: /^delete$/i }));
    await user.click(await screen.findByRole("button", { name: /skip this one/i }));

    await waitFor(() => expect(lastEventUpdate(fetchMock, session.encryptionKey)).not.toBeNull());
    const [skipped] = lastEventUpdate(fetchMock, session.encryptionKey)!.skippedOccurrences!;
    expect(new Date(skipped!).getTime()).not.toBe(seriesStart.getTime());
    expect(Math.abs(new Date(skipped!).getTime() - Date.now())).toBeLessThan(24 * HOUR);
  });

  it("skips a moved occurrence by the start the series gives it, not where it was moved to", async () => {
    const seriesStart = new Date(Date.now() - 10 * 24 * HOUR - HOUR);
    // Every occurrence near now moved half an hour later, so whichever one
    // the timeline labels is a moved one.
    const occurrenceOverrides = Array.from({ length: 21 }, (_, i) => {
      const occurrence = new Date(seriesStart.getTime() + i * 24 * HOUR);
      return {
        occurrence: occurrence.toISOString(),
        startTime: new Date(occurrence.getTime() + HOUR / 2).toISOString(),
        endTime: new Date(occurrence.getTime() + HOUR).toISOString(),
      };
    });
    const events: MockEvent[] = [
      {
        id: "00000000-0000-4000-8000-0000000000da",
        content: {
          title: "Standup",
          startTime: seriesStart.toISOString(),
          endTime: new Date(seriesStart.getTime() + HOUR / 4).toISOString(),
          recurrence: { freq: "DAILY", interval: 1 },
          occurrenceOverrides,
        },
      },
    ];
    const fetchMock = stubCapabilityServer(session, events);
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(await screen.findByRole("button", { name: "Standup" }));
    await user.click(await screen.findByRole("button", { name: /^delete$/i }));
    await user.click(await screen.findByRole("button", { name: /skip this one/i }));

    await waitFor(() => expect(lastEventUpdate(fetchMock, session.encryptionKey)).not.toBeNull());
    const [skipped] = lastEventUpdate(fetchMock, session.encryptionKey)!.skippedOccurrences!;
    expect(occurrenceOverrides.map((o) => o.occurrence)).toContain(skipped);
  });

  it("removes a view-only event from this schedule without deleting it for anyone else", async () => {
    const events: MockEvent[] = [
      {
        id: "00000000-0000-4000-8000-00000000005a",
        canEdit: false,
        content: { title: "Their party", startTime: new Date(Date.now() - HOUR).toISOString() },
      },
    ];
    const fetchMock = stubCapabilityServer(session, events);
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(await screen.findByRole("button", { name: "Their party" }));
    await user.click(await screen.findByRole("button", { name: /remove from my schedule/i }));

    await waitFor(() => expect(lastKeyringWrite(fetchMock, session)).toEqual([]));
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === "DELETE")).toBe(false);
  });

  it("opens sharing from the edit panel", async () => {
    // Sharing used to be reachable only from the hidden list view.
    stubCapabilityServer(session, [
      { id: "00000000-0000-4000-8000-000000000011", content: { title: "Dinner", startTime: new Date(Date.now() - HOUR).toISOString() } },
    ]);
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(await screen.findByRole("button", { name: "Dinner" }));
    await user.click(await screen.findByRole("button", { name: /^share$/i }));
    expect(await screen.findByRole("region", { name: /share dinner/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/username or one-time code/i)).toBeInTheDocument();
  });

  describe("focus around sharing and deleting", () => {
    // Regression (#87): both opened at the bottom of the page without
    // taking focus, so pressing the button seemed to do nothing.
    const start = new Date(Date.now() - HOUR).toISOString();
    const dinner: MockEvent = { id: "00000000-0000-4000-8000-000000000011", content: { title: "Dinner", startTime: start } };
    const gym: MockEvent = {
      id: "00000000-0000-4000-8000-000000000022",
      content: { title: "Gym", startTime: start, recurrence: { freq: "DAILY", interval: 1 } },
    };

    it("moves focus into the share panel, and back to the event when done", async () => {
      stubCapabilityServer(session, [dinner]);
      const user = userEvent.setup();
      render(<Harness />);
      await user.click(await screen.findByRole("button", { name: "Dinner" }));
      await user.click(screen.getByRole("button", { name: /^share$/i }));
      expect(screen.getByLabelText(/username or one-time code/i)).toHaveFocus();

      await user.click(screen.getByRole("button", { name: "Done" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Dinner" })).toHaveFocus();
    });

    it("moves focus to Cancel in the delete question, and back to the event on cancelling", async () => {
      stubCapabilityServer(session, [gym]);
      const user = userEvent.setup();
      render(<Harness />);
      await user.click(await screen.findByRole("button", { name: "Gym" }));
      await user.click(screen.getByRole("button", { name: /^delete$/i }));
      const question = screen.getByRole("dialog", { name: "Delete recurring event" });
      expect(question).toHaveAccessibleDescription(/repeats\. Skip just this one/);
      expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Gym" })).toHaveFocus();
    });

    it.each(["Skip this one", "Delete whole series"])("keeps focus on the timeline after '%s'", async (choice) => {
      stubCapabilityServer(session, [gym]);
      const user = userEvent.setup();
      render(<Harness />);
      await user.click(await screen.findByRole("button", { name: "Gym" }));
      await user.click(screen.getByRole("button", { name: /^delete$/i }));
      await user.click(screen.getByRole("button", { name: choice }));
      expect(screen.getByRole("group", { name: "Timeline events" })).toHaveFocus();
    });
  });

  it("falls back to cached events with an offline notice when the network fails", async () => {
    localStorage.setItem(
      `schedule-app:event-cache:${session.userId}`,
      JSON.stringify([
        { id: "c1", title: "Cached meeting", startTime: new Date(Date.now() - HOUR).toISOString(), canEdit: true },
      ])
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    render(<Harness />);
    expect(await screen.findByText(/you.re offline/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cached meeting" })).toBeInTheDocument();
  });

  const SERIES = "00000000-0000-4000-8000-0000000000da";
  /** Repeats daily and ends today; `extra` can take away what is left. */
  const lastDay = (extra: Partial<EventContent> = {}): MockEvent => {
    const start = new Date(Date.now() - HOUR);
    const until = new Date(start.getTime() + HOUR / 2).toISOString();
    const content = { title: "Standup", startTime: start.toISOString(), recurrence: { freq: "DAILY" as const, interval: 1, until }, ...extra };
    return { id: SERIES, content };
  };

  it("offers only to delete the series when its last occurrence is deleted", async () => {
    stubCapabilityServer(session, [lastDay()]);
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Standup" }));
    await user.click(await screen.findByRole("button", { name: /^delete$/i }));
    const question = await screen.findByRole("dialog", { name: /delete recurring event/i });
    expect(question).toHaveTextContent(/no other occurrences left/i);
    expect(screen.queryByRole("button", { name: /skip this one/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /delete whole series/i })).toBeInTheDocument();
  });

  it.each([
    ["ends before it starts", { recurrence: { freq: "DAILY" as const, interval: 1, until: "2020-01-01T00:00:00.000Z" } }],
    ["has every occurrence skipped", "skipped"],
  ])("lists a stored series that %s, to open and delete it", async (_name, extra) => {
    const event = lastDay(typeof extra === "string" ? {} : extra);
    if (extra === "skipped") event.content.skippedOccurrences = [event.content.startTime];
    const fetchMock = stubCapabilityServer(session, [event]);
    const user = userEvent.setup();
    render(<Harness />);
    const list = await screen.findByRole("region", { name: /1 event isn’t on the timeline/i });
    await user.click(within(list).getByRole("button", { name: "Open Standup" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Edit Standup" })).getByRole("button", { name: /^delete$/i }));
    expect(await screen.findByRole("dialog", { name: /delete recurring event/i })).toHaveTextContent(/has no occurrences left/i);
    await user.click(screen.getByRole("button", { name: /delete whole series/i }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => c[0] === `/api/events/${SERIES}` && c[1]?.method === "DELETE")).toBe(true)
    );
  });

  it("doesn't list events that are on the timeline", async () => {
    stubCapabilityServer(session, [lastDay()]);
    render(<Harness />);
    await screen.findByRole("button", { name: "Standup" });
    expect(screen.queryByRole("region", { name: /on the timeline/i })).not.toBeInTheDocument();
  });
});
