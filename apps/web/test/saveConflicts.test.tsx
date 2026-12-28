import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptEnvelope, encryptEnvelope, generateSymmetricKey } from "@schedule-app/crypto";
import type { EventContent } from "@schedule-app/shared";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { listEvents, updateEvent } from "../src/lib/events.js";
import { clearKeyringCache } from "../src/lib/keyring.js";
import { ChangedElsewhereError } from "../src/lib/mergeChanges.js";
import type { Session } from "../src/lib/session.js";
import { testSession } from "./testSession.js";

const id = "00000000-0000-4000-8000-000000000001";
const key = generateSymmetricKey();
const at = (hour: number) => `2027-03-10T${String(hour).padStart(2, "0")}:00:00.000Z`;
const dentist: EventContent = { title: "Dentist", startTime: at(9), endTime: at(10) };

let session: Session;
let envelope: { nonce: string };
/** Called before each save arrives, with how many came before it. */
let beforeSave: (nth: number) => void;
let puts: { expectedNonce?: string }[];

const stored = () => decryptEnvelope<EventContent>(envelope as never, key);
/** Another device saves, knowing the newest version. */
const elsewhere = (changes: Partial<EventContent>) => {
  envelope = encryptEnvelope({ ...stored(), ...changes }, key, "event");
};

beforeEach(() => {
  localStorage.clear();
  clearKeyringCache();
  session = testSession();
  envelope = encryptEnvelope(dentist, key, "event");
  beforeSave = () => {};
  puts = [];
  const entries = [{ eventId: id, viewToken: "v", editToken: "e", eventKey: key, addedAt: "x" }];
  const keyring = encryptEnvelope({ entries }, session.encryptionKey, "keyring");
  const reply = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === "/api/keyring") return reply(200, { keyring, version: 1 });
      if (url === "/api/events/batch-read") return reply(200, { events: [{ id, envelope, updatedAt: at(1) }] });
      const body = JSON.parse(init.body as string);
      beforeSave(puts.length);
      puts.push(body);
      if (body.expectedNonce !== envelope.nonce) return reply(409, { error: "conflict" });
      envelope = body.envelope;
      return reply(200, { event: { id } });
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("saving while another device saves", () => {
  const read = async () => (await listEvents(session)).events[0]!;

  it("starts again from the newest version, so both changes stay", async () => {
    const base = await read();
    beforeSave = (nth) => {
      if (nth === 0) elsewhere({ title: "Dentist, Elm Street" });
      if (nth === 1) elsewhere({ important: true });
    };
    const read0 = envelope.nonce;
    await updateEvent(session, base, { location: "Elm Street" });
    expect(stored()).toEqual({ ...dentist, title: "Dentist, Elm Street", important: true, location: "Elm Street" });
    expect(puts).toHaveLength(3);
    expect(puts[0]!.expectedNonce).toBe(read0);
  });

  it("refuses when the same field was changed at that moment, and changes nothing", async () => {
    const base = await read();
    beforeSave = (nth) => nth === 0 && elsewhere({ title: "Theirs" });
    await expect(updateEvent(session, base, { title: "Mine" })).rejects.toThrow(ChangedElsewhereError);
    expect(stored().title).toBe("Theirs");
  });

  it("gives up after a few tries, and says so", async () => {
    const base = await read();
    beforeSave = (nth) => elsewhere({ description: `${nth}` });
    await expect(updateEvent(session, base, { title: "Mine" })).rejects.toThrow(/wasn't saved/);
    expect(puts).toHaveLength(5);
    expect(stored().title).toBe("Dentist");
  });
});

describe("in the schedule", () => {
  async function open() {
    const { result } = renderHook(() => useEvents(session));
    await waitFor(() => expect(result.current.loading).toBe(false));
    return result;
  }

  it("tells the person, shows what is stored, and lets them replace it", async () => {
    const result = await open();
    elsewhere({ title: "Theirs" });
    let saved: boolean | undefined;
    await act(async () => void (saved = await result.current.change(id, { title: "Mine" })));
    expect(saved).toBe(false);
    expect(result.current.error).toMatch(/title .* wasn't saved/);
    expect(result.current.events[0]!.title).toBe("Theirs");
    await act(async () => void (saved = await result.current.change(id, { title: "Mine" })));
    expect(saved).toBe(true);
    expect(stored().title).toBe("Mine");
  });

  it("tells the person when it was read again while the form was open", async () => {
    const result = await open();
    const shown = result.current.events[0]!;
    elsewhere({ title: "Theirs" });
    await act(() => result.current.refresh());
    expect(result.current.events[0]!.title).toBe("Theirs");
    let saved: boolean | undefined;
    const save = () => act(async () => void (saved = await result.current.change(id, { title: "Mine" }, shown)));
    await save();
    expect(saved).toBe(false);
    expect(stored().title).toBe("Theirs");
    // Told once. Saving again replaces it, unless it changed once more.
    elsewhere({ title: "Theirs again" });
    await save();
    expect(saved).toBe(false);
    await save();
    expect(saved).toBe(true);
    expect(stored().title).toBe("Mine");
  });

  it("doesn't take its own saves for another device's", async () => {
    const result = await open();
    // All asked for at once, from the same render.
    const { change } = result.current;
    let saved: boolean[] = [];
    await act(async () => {
      saved = await Promise.all([
        change(id, { startTime: at(11), endTime: at(12) }),
        change(id, { startTime: at(13), endTime: at(14) }),
        change(id, { title: "Moved twice" }),
        change(id, { title: "Moved twice, renamed twice" }),
      ]);
    });
    expect(saved).toEqual([true, true, true, true]);
    expect(stored()).toEqual({ title: "Moved twice, renamed twice", startTime: at(13), endTime: at(14) });
    expect(result.current.error).toBeNull();
    // Nor does one that fails hold up the next.
    elsewhere({ title: "Theirs" });
    await act(async () => {
      saved = await Promise.all([change(id, { title: "Mine" }), change(id, { important: true })]);
    });
    expect(saved).toEqual([false, true]);
    expect(stored()).toMatchObject({ title: "Theirs", important: true });
  });
});

describe("a form that stays open after saving", () => {
  const HOUR = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  /** Daily; today's is an hour later than usual. */
  const pills: EventContent = {
    title: "Pills",
    startTime: iso(now - 48 * HOUR),
    recurrence: { freq: "DAILY", interval: 1 },
    occurrenceOverrides: [{ occurrence: iso(now), startTime: iso(now + HOUR) }],
  };
  function Harness() {
    return <Schedule session={session} data={useEvents(session)} />;
  }
  async function putBack() {
    envelope = encryptEnvelope(pills, key, "event");
    render(<Harness />);
    const moved = await waitFor(() => {
      const found = screen.getAllByRole("button", { name: /Pills/ }).find((b) => b.matches(".event-modal-label"));
      return found!;
    });
    fireEvent.click(moved);
    const panel = await screen.findByRole("dialog", { name: "Edit Pills" });
    fireEvent.click(within(panel).getByRole("button", { name: /^Put .* back/ }));
    await waitFor(() => expect(stored().occurrenceOverrides ?? []).toEqual([]));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: /^Put .* back/ })).toBeNull());
    return within(panel);
  }
  const toLocal = (ms: number) => iso(ms - new Date(ms).getTimezoneOffset() * 60_000).slice(0, 16);

  it("doesn't take what was saved from it for another device's change", async () => {
    const panel = await putBack();
    fireEvent.click(panel.getByRole("radio", { name: /Only this one/ }));
    fireEvent.change(panel.getByLabelText("Starts"), { target: { value: toLocal(now + 2 * HOUR) } });
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(stored().occurrenceOverrides).toHaveLength(1));
    expect(panel.queryByText(/Another device/)).toBeNull();
  });

  it("still tells about another device's change that came along", async () => {
    beforeSave = (nth) => nth === 0 && elsewhere({ title: "Theirs" });
    const panel = await putBack();
    fireEvent.change(panel.getByLabelText("Title"), { target: { value: "Mine" } });
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    expect(await panel.findByText(/Another device changed the title/)).toBeInTheDocument();
    expect(stored().title).toBe("Theirs");
  });
});
