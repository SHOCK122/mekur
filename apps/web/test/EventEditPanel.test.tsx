import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EventEditPanel } from "../src/components/EventEditPanel.js";
import type { DecryptedEvent } from "../src/lib/events.js";
import { toLocalInput } from "../src/lib/datetime.js";

function makeEvent(overrides: Partial<DecryptedEvent> = {}): DecryptedEvent {
  return {
    id: "e1",
    title: "Standup",
    startTime: "2026-08-01T09:00:00.000Z",
    endTime: "2026-08-01T09:30:00.000Z",
    canEdit: true,
    ...overrides,
  } as DecryptedEvent;
}

function handlers() {
  return {
    onSave: vi.fn().mockResolvedValue(true),
    onDelete: vi.fn(),
    onLeave: vi.fn(),
    onShare: vi.fn(),
    onClose: vi.fn(),
    returnFocus: vi.fn(),
  };
}

/** What a date field holds for an instant, whatever the time zone here. */
const local = (iso: string) => toLocalInput(new Date(iso));

describe("EventEditPanel", () => {
  it("opens as a labelled dialog with the event's current values", async () => {
    render(
      <EventEditPanel {...handlers()} event={makeEvent()} onSave={vi.fn().mockResolvedValue(true)} onDelete={vi.fn()} onClose={vi.fn()} />
    );
    const dialog = screen.getByRole("dialog", { name: /edit standup/i });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText(/title/i)).toHaveValue("Standup");
  });

  it("saves edited values", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(
      <EventEditPanel {...handlers()} event={makeEvent()} onSave={onSave} onDelete={vi.fn()} onClose={vi.fn()} />
    );

    const title = screen.getByLabelText(/title/i);
    await user.clear(title);
    await user.type(title, "Renamed");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0].title).toBe("Renamed");
  }, 15_000);

  describe("moment or continuous", () => {
    it("offers Continuous only while there is no end", async () => {
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={makeEvent()} />);
      expect(screen.queryByRole("checkbox", { name: /continuous/i })).toBeNull();
      await user.clear(screen.getByLabelText(/ends/i));
      expect(screen.getByRole("checkbox", { name: /continuous/i })).not.toBeChecked();
    }, 15_000);

    it("shows a stored moment unticked and a continuous item ticked", () => {
      const { unmount } = render(<EventEditPanel {...handlers()} event={makeEvent({ endTime: undefined })} />);
      expect(screen.getByRole("checkbox", { name: /continuous/i })).not.toBeChecked();
      unmount();
      render(<EventEditPanel {...handlers()} event={makeEvent({ endTime: undefined, continuous: true })} />);
      expect(screen.getByRole("checkbox", { name: /continuous/i })).toBeChecked();
    });

    it("makes a moment continuous", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={makeEvent({ endTime: undefined })} onSave={onSave} />);
      await user.click(screen.getByRole("checkbox", { name: /continuous/i }));
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0]).toEqual({ continuous: true });
    }, 15_000);

    it("switches a continuous item back to a moment", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(
        <EventEditPanel {...handlers()} event={makeEvent({ endTime: undefined, continuous: true })} onSave={onSave} />
      );
      await user.click(screen.getByRole("checkbox", { name: /continuous/i }));
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      const changes = onSave.mock.calls[0]![0];
      // Sent as an explicit undefined so it replaces the stored flag.
      expect(changes).toHaveProperty("continuous");
      expect(changes.continuous).toBeUndefined();
    }, 15_000);

    it("drops the flag once the item has an end", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(
        <EventEditPanel {...handlers()} event={makeEvent({ endTime: undefined, continuous: true })} onSave={onSave} />
      );
      fireEvent.change(screen.getByLabelText(/ends/i), { target: { value: local("2026-08-01T10:00:00.000Z") } });
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      const changes = onSave.mock.calls[0]![0];
      expect(changes.endTime).toBeDefined();
      expect(changes.continuous).toBeUndefined();
    }, 15_000);
  });

  it("lets an end time be cleared, making the event a moment", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(
      <EventEditPanel {...handlers()} event={makeEvent()} onSave={onSave} onDelete={vi.fn()} onClose={vi.fn()} />
    );

    await user.clear(screen.getByLabelText(/ends/i));
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    // Clearing is a legitimate way to make an event a moment, not an error.
    expect(onSave.mock.calls[0]![0]).toHaveProperty("endTime", undefined);
  }, 15_000);

  it("refuses an end before the start rather than saving it", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(
      <EventEditPanel {...handlers()} event={makeEvent()} onSave={onSave} onDelete={vi.fn()} onClose={vi.fn()} />
    );

    // In one go: focus moves to the title just after opening, which can cut
    // typing short.
    fireEvent.change(screen.getByLabelText(/ends/i), { target: { value: local("2026-08-01T08:00:00.000Z") } });
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/must be after/i);
    expect(onSave).not.toHaveBeenCalled();
  }, 15_000);

  it("requires a title", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(
      <EventEditPanel {...handlers()} event={makeEvent()} onSave={onSave} onDelete={vi.fn()} onClose={vi.fn()} />
    );
    await user.clear(screen.getByLabelText(/title/i));
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  }, 15_000);

  it("toggles importance", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(
      <EventEditPanel {...handlers()} event={makeEvent()} onSave={onSave} onDelete={vi.fn()} onClose={vi.fn()} />
    );
    await user.click(screen.getByLabelText(/mark as important/i));
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0].important).toBe(true);
  }, 15_000);

  it("saves only what was changed, also when the event was read again meanwhile", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    const { rerender } = render(<EventEditPanel {...handlers()} event={makeEvent()} onSave={onSave} />);
    await user.click(screen.getByLabelText(/mark as important/i));
    const elsewhere = makeEvent({ title: "Stand-up", startTime: "2026-08-01T08:00:00.000Z" });
    rerender(<EventEditPanel {...handlers()} event={elsewhere} onSave={onSave} />);
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0]).toEqual({ important: true });
  });

  it("just closes when nothing was changed", async () => {
    const h = handlers();
    const user = userEvent.setup();
    render(<EventEditPanel {...h} event={makeEvent()} />);
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(h.onClose).toHaveBeenCalled());
    expect(h.onSave).not.toHaveBeenCalled();
  });

  it("closes on Escape, so it is dismissible from the keyboard", async () => {
    const onClose = vi.fn();
    render(
      <EventEditPanel {...handlers()} event={makeEvent()} onSave={vi.fn().mockResolvedValue(true)} onDelete={vi.fn()} onClose={onClose} />
    );
    // jsdom doesn't turn Escape into a cancel, as browsers do (see e2e/).
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    // Closing waits for the collapse animation before unmounting.
    await waitFor(() => expect(onClose).toHaveBeenCalled(), { timeout: 2000 });
  }, 15_000);

  it("saves once while a save is in progress, and Save keeps focus if it fails", async () => {
    // Regression (#88): Save was natively disabled meanwhile, which drops focus.
    let finish!: (saved: boolean) => void;
    const onSave = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    render(<EventEditPanel {...handlers()} event={makeEvent()} onSave={onSave} />);
    await user.click(screen.getByLabelText(/mark as important/i));
    await user.click(screen.getByRole("button", { name: "Save" }));
    const saving = screen.getByRole("button", { name: "Saving…" });
    expect(saving).toHaveAttribute("aria-disabled", "true");
    await user.click(saving);
    expect(onSave).toHaveBeenCalledTimes(1);

    finish(false);
    expect(await screen.findByRole("button", { name: "Save" })).toHaveFocus();
  });

  it("focuses the title on opening, and never takes focus back from another field", async () => {
    render(<EventEditPanel {...handlers()} event={makeEvent()} />);
    expect(screen.getByLabelText(/title/i)).toHaveFocus();

    // Regression (#75): the title took focus 180ms after opening.
    const ends = screen.getByLabelText(/ends/i);
    ends.focus();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ends).toHaveFocus();
  });

  it("animates outward from the event that was clicked", () => {
    render(
      <EventEditPanel
        event={makeEvent()}
        origin={{ left: 100, top: 50, width: 40, height: 20 }}
        {...handlers()}
      />
    );
    // The transform origin points at the event's centre, so the growth
    // visibly indicates which modal is being expanded.
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.getPropertyValue("--origin-x")).toBe("120px");
    expect(dialog.style.getPropertyValue("--origin-y")).toBe("60px");
  });

  it("edits the repeat rule, including an end date", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<EventEditPanel {...handlers()} event={makeEvent()} onSave={onSave} />);

    await user.click(screen.getByRole("button", { name: /repeat/i }));
    await user.clear(screen.getByLabelText(/repeat interval/i));
    await user.type(screen.getByLabelText(/repeat interval/i), "2");
    await user.selectOptions(screen.getByLabelText(/repeat unit/i), "WEEKLY");
    // Set the value in one go, as a date picker does: typing into a date
    // input character by character is timing-sensitive in jsdom, which
    // sanitises each partial date to "".
    fireEvent.change(screen.getByLabelText(/repeat until/i), { target: { value: "2026-12-31" } });
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const { recurrence } = onSave.mock.calls[0]![0];
    expect(recurrence.freq).toBe("WEEKLY");
    expect(recurrence.interval).toBe(2);
    expect(new Date(recurrence.until).getFullYear()).toBe(2026);
  });

  it.each([
    ["an earlier end of the repeat", /repeat until/i, local("2026-07-31T09:00:00.000Z").slice(0, 10)],
    ["a start after the end of the repeat", /starts/i, "2026-08-20T09:00"],
  ])("refuses %s", async (_name, field, value) => {
    const onSave = vi.fn();
    const recurrence = { freq: "DAILY" as const, interval: 1, until: "2026-08-10T12:00:00.000Z" };
    render(<EventEditPanel {...handlers()} event={makeEvent({ endTime: undefined, recurrence })} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/can't end before the event starts/i);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps weekdays it doesn't expose when the interval changes", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    // At an hour that is on the same day here and in UTC: only then does the
    // rule get this device's time zone, as its days stay the same.
    const early = new Date(2026, 7, 1).getTimezoneOffset() <= 0;
    const startTime = new Date(2026, 7, 1, early ? 15 : 5).toISOString();
    const recurrence = { freq: "WEEKLY" as const, interval: 1, byDay: ["MO" as const, "WE" as const] };
    const event = makeEvent({ startTime, endTime: undefined, recurrence });
    render(<EventEditPanel {...handlers()} event={event} onSave={onSave} />);
    await user.clear(screen.getByLabelText(/repeat interval/i));
    await user.type(screen.getByLabelText(/repeat interval/i), "3");
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0].recurrence).toEqual({
      freq: "WEEKLY",
      interval: 3,
      byDay: ["MO", "WE"],
      tzid: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  it("lists skipped occurrences and restores one", async () => {
    // Restoring used to live only in the (since removed) list view.
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    const skipped = ["2026-08-02T09:00:00.000Z", "2026-08-03T09:00:00.000Z"];
    const event = makeEvent({ recurrence: { freq: "DAILY", interval: 1 }, skippedOccurrences: skipped });
    render(<EventEditPanel {...handlers()} event={event} onSave={onSave} />);

    const restoreButtons = screen.getAllByRole("button", { name: /^restore/i });
    expect(restoreButtons).toHaveLength(2);
    await user.click(restoreButtons[0]!);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0]).toEqual({ skippedOccurrences: [skipped[1]] });
  });

  it("refuses to save a series with every occurrence skipped", async () => {
    const onSave = vi.fn();
    const recurrence = { freq: "DAILY" as const, interval: 1, until: "2026-08-02T23:00:00.000Z" };
    const event = makeEvent({ recurrence, skippedOccurrences: ["2026-08-01T09:00:00.000Z"] });
    render(<EventEditPanel {...handlers()} event={event} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText(/repeat until/i), {
      target: { value: local("2026-08-01T09:00:00.000Z").slice(0, 10) },
    });
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/every occurrence is skipped/i);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("doesn't list leftover skips of an event that no longer repeats", () => {
    const event = makeEvent({ skippedOccurrences: ["2026-08-01T09:00:00.000Z"] });
    render(<EventEditPanel {...handlers()} event={event} />);
    expect(screen.queryByRole("region", { name: /skipped occurrences/i })).not.toBeInTheDocument();
  });

  it("offers sharing for an editable event", async () => {
    const h = handlers();
    const user = userEvent.setup();
    render(<EventEditPanel {...h} event={makeEvent()} />);
    await user.click(screen.getByRole("button", { name: /^share$/i }));
    expect(h.onShare).toHaveBeenCalled();
  });

  it("is read-only for a view-only event, offering removal instead of delete", async () => {
    const h = handlers();
    const user = userEvent.setup();
    render(<EventEditPanel {...h} event={makeEvent({ canEdit: false })} />);

    expect(screen.getByRole("dialog", { name: /view standup/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/title/i)).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^save$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^delete$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^share$/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /remove from my schedule/i }));
    expect(h.onLeave).toHaveBeenCalled();
  });

  it("shows a save failure reported by the owner", () => {
    render(<EventEditPanel {...handlers()} event={makeEvent()} saveError="Network down" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Network down");
  });

  it("keeps an untouched start time exact, so a series doesn't shift on rename", async () => {
    // Regression: the inputs show minutes, so saving any edit rounded a
    // start like 09:00:42 down to 09:00 -- shifting every occurrence of a
    // series and un-skipping its skipped dates.
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    const event = makeEvent({
      startTime: "2026-08-01T09:00:42.000Z",
      endTime: "2026-08-01T09:30:42.000Z",
      recurrence: { freq: "DAILY", interval: 1 },
      skippedOccurrences: ["2026-08-02T09:00:42.000Z"],
    });
    render(<EventEditPanel {...handlers()} event={event} onSave={onSave} />);
    const title = screen.getByLabelText(/title/i);
    await user.clear(title);
    await user.type(title, "Renamed");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    // Only the title: untouched times keep what is stored.
    expect(onSave.mock.calls[0]![0]).toEqual({ title: "Renamed" });
  });

  it("still saves a start time the person actually changed", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<EventEditPanel {...handlers()} event={makeEvent({ startTime: "2026-08-01T09:00:42.000Z" })} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: local("2026-08-01T08:15:00.000Z") } });
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0].startTime).toBe("2026-08-01T08:15:00.000Z");
  });

  describe("monthly and yearly patterns", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // Tuesday 20 January 2026, 09:00 local: the third Tuesday.
    const tuesday = new Date(2026, 0, 20, 9).toISOString();

    it("repeats on the third Tuesday of every month, in the local time zone", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={makeEvent({ startTime: tuesday, endTime: undefined })} onSave={onSave} />);

      await user.click(screen.getByRole("button", { name: /repeat/i }));
      expect(screen.queryByLabelText(/repeat on/i)).not.toBeInTheDocument();
      await user.selectOptions(screen.getByLabelText(/repeat unit/i), "MONTHLY");
      const on = screen.getByLabelText(/repeat on/i);
      expect(Array.from((on as HTMLSelectElement).options).map((o) => o.text)).toEqual([
        "On day 20",
        "On the third Tuesday",
      ]);
      await user.selectOptions(on, "On the third Tuesday");
      await user.click(screen.getByRole("button", { name: /^save$/i }));

      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0].recurrence).toEqual({
        freq: "MONTHLY",
        interval: 1,
        byDay: ["TU"],
        bySetPos: [3],
        tzid: zone,
      });
    });

    it("keeps the kind of pattern when the start moves", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      const event = makeEvent({
        startTime: tuesday,
        endTime: undefined,
        recurrence: { freq: "MONTHLY", interval: 1, byDay: ["TU"], bySetPos: [3], tzid: zone },
      });
      render(<EventEditPanel {...handlers()} event={event} onSave={onSave} />);
      expect(screen.getByLabelText(/repeat on/i)).toHaveDisplayValue("On the third Tuesday");

      // Wednesday 7 January: the first Wednesday.
      fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: "2026-01-07T09:00" } });
      expect(screen.getByLabelText(/repeat on/i)).toHaveDisplayValue("On the first Wednesday");
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0].recurrence).toMatchObject({ byDay: ["WE"], bySetPos: [1] });
    });

    it("starts a new monthly rule on the same date, in the local zone", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={makeEvent({ startTime: tuesday, endTime: undefined })} onSave={onSave} />);
      await user.click(screen.getByRole("button", { name: /repeat/i }));
      await user.selectOptions(screen.getByLabelText(/repeat unit/i), "MONTHLY");
      expect(screen.getByLabelText(/repeat on/i)).toHaveDisplayValue("On day 20");
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0].recurrence).toEqual({ freq: "MONTHLY", interval: 1, tzid: zone });
    });

    it("still carries the pattern over when the start passes through empty", async () => {
      const event = makeEvent({
        startTime: tuesday,
        endTime: undefined,
        recurrence: { freq: "MONTHLY", interval: 1, byDay: ["TU"], bySetPos: [3], tzid: zone },
      });
      render(<EventEditPanel {...handlers()} event={event} />);
      fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: "" } });
      fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: "2026-01-07T09:00" } });
      expect(screen.getByLabelText(/repeat on/i)).toHaveDisplayValue("On the first Wednesday");
    });

    it("opens a rule with an unknown time zone instead of crashing", () => {
      const event = makeEvent({
        startTime: tuesday,
        recurrence: { freq: "MONTHLY", interval: 1, byDay: ["TU"], bySetPos: [3], tzid: "Nowhere/Nope" },
      });
      render(<EventEditPanel {...handlers()} event={event} />);
      expect(screen.getByLabelText(/repeat on/i)).toBeInTheDocument();
    });

    it("drops the pattern, but not the zone, when the unit changes from months to weeks", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      const event = makeEvent({
        startTime: tuesday,
        endTime: undefined,
        recurrence: { freq: "MONTHLY", interval: 1, byDay: ["TU"], bySetPos: [3], tzid: zone },
      });
      render(<EventEditPanel {...handlers()} event={event} onSave={onSave} />);
      await user.selectOptions(screen.getByLabelText(/repeat unit/i), "WEEKLY");
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0].recurrence).toEqual({ freq: "WEEKLY", interval: 1, tzid: zone });
    });

    it("shows a rule that matches no offered pattern as it is, and keeps it", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      const event = makeEvent({
        startTime: tuesday,
        endTime: undefined,
        recurrence: { freq: "MONTHLY", interval: 1, byMonthDay: [1, 15] },
      });
      render(<EventEditPanel {...handlers()} event={event} onSave={onSave} />);
      expect(screen.getByLabelText(/repeat on/i)).toHaveDisplayValue("Repeats every month on day 1 and day 15");
      fireEvent.change(screen.getByLabelText(/repeat interval/i), { target: { value: "2" } });
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0].recurrence).toEqual({ freq: "MONTHLY", interval: 2, byMonthDay: [1, 15] });
    });
  });

  describe("changing only one occurrence", () => {
    const series = makeEvent({ recurrence: { freq: "DAILY", interval: 1 } });
    const wednesday = new Date("2026-08-05T09:00:00.000Z");
    it("is offered only for an occurrence of a series this account can edit", () => {
      const { unmount } = render(<EventEditPanel {...handlers()} event={makeEvent()} occurrence={wednesday} />);
      expect(screen.queryByRole("radio", { name: /only this one/i })).not.toBeInTheDocument();
      unmount();
      const view = render(
        <EventEditPanel {...handlers()} event={{ ...series, canEdit: false }} occurrence={wednesday} />
      );
      expect(screen.queryByRole("radio", { name: /only this one/i })).not.toBeInTheDocument();
      view.unmount();
      render(<EventEditPanel {...handlers()} event={series} occurrence={wednesday} />);
      expect(screen.getByRole("radio", { name: /every occurrence/i })).toBeChecked();
    });

    it("moves just that occurrence, and saves nothing else", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={series} occurrence={wednesday} onSave={onSave} />);

      await user.click(screen.getByRole("radio", { name: /only this one/i }));
      // The occurrence's own times, not the series' first.
      expect(screen.getByLabelText(/starts/i)).toHaveValue(local("2026-08-05T09:00:00.000Z"));
      expect(screen.getByLabelText(/ends/i)).toHaveValue(local("2026-08-05T09:30:00.000Z"));
      expect(screen.getByLabelText(/title/i)).toBeDisabled();
      expect(screen.queryByLabelText(/repeat/i)).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: local("2026-08-05T15:00:00.000Z") } });
      fireEvent.change(screen.getByLabelText(/ends/i), { target: { value: local("2026-08-05T16:00:00.000Z") } });
      await user.click(screen.getByRole("button", { name: /^save$/i }));

      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0]).toEqual({
        occurrenceOverrides: [
          {
            occurrence: "2026-08-05T09:00:00.000Z",
            startTime: "2026-08-05T15:00:00.000Z",
            endTime: "2026-08-05T16:00:00.000Z",
          },
        ],
      });
    }, 15_000);

    it("refuses an end before the start", async () => {
      const onSave = vi.fn();
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={series} occurrence={wednesday} onSave={onSave} />);
      await user.click(screen.getByRole("radio", { name: /only this one/i }));
      fireEvent.change(screen.getByLabelText(/ends/i), { target: { value: local("2026-08-05T08:00:00.000Z") } });
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/must be after/i);
      expect(onSave).not.toHaveBeenCalled();
    });

    const moved = {
      ...series,
      occurrenceOverrides: [
        { occurrence: "2026-08-05T09:00:00.000Z", startTime: "2026-08-05T15:00:30.000Z" },
      ],
    };

    it("opens a moved occurrence at its moved times, and keeps them exactly when untouched", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={moved} occurrence={wednesday} onSave={onSave} />);
      await user.click(screen.getByRole("radio", { name: /only this one/i }));
      expect(screen.getByLabelText(/starts/i)).toHaveValue(local("2026-08-05T15:00:30.000Z"));
      // Moved open-ended.
      expect(screen.getByLabelText(/ends/i)).toHaveValue("");
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0].occurrenceOverrides).toEqual(moved.occurrenceOverrides);
    });

    it("stops counting an occurrence as moved once it is back where the series has it", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={moved} occurrence={wednesday} onSave={onSave} />);
      await user.click(screen.getByRole("radio", { name: /only this one/i }));
      fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: local("2026-08-05T09:00:00.000Z") } });
      fireEvent.change(screen.getByLabelText(/ends/i), { target: { value: local("2026-08-05T09:30:00.000Z") } });
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0]).toEqual({ occurrenceOverrides: [] });
    });

    it("lists moved occurrences and can put one back", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={moved} onSave={onSave} />);
      const list = screen.getByRole("region", { name: /moved occurrences/i });
      expect(list).toHaveTextContent("→");
      await user.click(screen.getByRole("button", { name: /^put .* back$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0]).toEqual({ occurrenceOverrides: [] });
    });

    it("lists only moves that apply, and survives unreadable ones", () => {
      const event = {
        ...series,
        occurrenceOverrides: [
          ...moved.occurrenceOverrides,
          // Left behind by a change to the series: it no longer occurs at 10:00.
          { occurrence: "2026-08-06T10:00:00.000Z", startTime: "2026-08-06T15:00:00.000Z" },
          { occurrence: "not a date", startTime: "also not" },
        ],
      } as DecryptedEvent;
      render(<EventEditPanel {...handlers()} event={event} occurrence={wednesday} />);
      expect(screen.getAllByRole("button", { name: /^put .* back$/i })).toHaveLength(1);
    });

    it("drops moves that no longer apply when saving another", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      const stale = { occurrence: "2026-08-06T10:00:00.000Z", startTime: "2026-08-06T15:00:00.000Z" };
      render(
        <EventEditPanel
          {...handlers()}
          event={{ ...series, occurrenceOverrides: [stale] }}
          occurrence={wednesday}
          onSave={onSave}
        />
      );
      await user.click(screen.getByRole("radio", { name: /only this one/i }));
      fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: local("2026-08-05T15:00:00.000Z") } });
      fireEvent.change(screen.getByLabelText(/ends/i), { target: { value: "" } });
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0]![0].occurrenceOverrides).toEqual([
        { occurrence: "2026-08-05T09:00:00.000Z", startTime: "2026-08-05T15:00:00.000Z" },
      ]);
    });

    it("refuses to move more occurrences than the schema allows", async () => {
      const onSave = vi.fn();
      const user = userEvent.setup();
      // 200 moves of the occurrences after Wednesday.
      const full = Array.from({ length: 200 }, (_, i) => {
        const iso = new Date(Date.UTC(2026, 7, 6 + i, 9)).toISOString();
        return { occurrence: iso, startTime: new Date(Date.UTC(2026, 7, 6 + i, 15)).toISOString() };
      });
      render(
        <EventEditPanel
          {...handlers()}
          event={{ ...series, occurrenceOverrides: full }}
          occurrence={wednesday}
          onSave={onSave}
        />
      );
      await user.click(screen.getByRole("radio", { name: /only this one/i }));
      fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: local("2026-08-05T15:00:00.000Z") } });
      fireEvent.change(screen.getByLabelText(/ends/i), { target: { value: "" } });
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/at most 200/i);
      expect(onSave).not.toHaveBeenCalled();
    });

    it("shows the series' saved title while only times can change", async () => {
      const user = userEvent.setup();
      render(<EventEditPanel {...handlers()} event={series} occurrence={wednesday} />);
      const title = screen.getByLabelText(/title/i);
      await user.clear(title);
      await user.type(title, "Retro");
      await user.click(screen.getByRole("radio", { name: /only this one/i }));
      expect(screen.getByLabelText(/title/i)).toHaveValue("Standup");
      await user.click(screen.getByRole("radio", { name: /every occurrence/i }));
      expect(screen.getByLabelText(/title/i)).toHaveValue("Retro");
    });

    it("carries skips and moves along when the series' start moves", async () => {
      const onSave = vi.fn().mockResolvedValue(true);
      const user = userEvent.setup();
      render(
        <EventEditPanel
          {...handlers()}
          event={{ ...moved, skippedOccurrences: ["2026-08-04T09:00:00.000Z"] }}
          occurrence={wednesday}
          onSave={onSave}
        />
      );
      fireEvent.change(screen.getByLabelText(/starts/i), { target: { value: local("2026-08-01T10:00:00.000Z") } });
      fireEvent.change(screen.getByLabelText(/ends/i), { target: { value: local("2026-08-01T10:30:00.000Z") } });
      await user.click(screen.getByRole("button", { name: /^save$/i }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      const saved = onSave.mock.calls[0]![0];
      expect(saved.skippedOccurrences).toEqual(["2026-08-04T10:00:00.000Z"]);
      expect(saved.occurrenceOverrides).toEqual([
        { occurrence: "2026-08-05T10:00:00.000Z", startTime: "2026-08-05T15:00:30.000Z" },
      ]);
    });

    it("shows moved occurrences to a view-only holder without offering to put them back", () => {
      render(<EventEditPanel {...handlers()} event={{ ...moved, canEdit: false }} />);
      expect(screen.getByRole("region", { name: /moved occurrences/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^put .* back$/i })).not.toBeInTheDocument();
    });
  });
});
