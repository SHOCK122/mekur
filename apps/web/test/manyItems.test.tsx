import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptEnvelope, generateSymmetricKey } from "@schedule-app/crypto";
import { MAX_KEYRING_CIPHERTEXT } from "@schedule-app/shared";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { saveEventCache } from "../src/lib/eventCache.js";
import { createEvent, deleteEvent, listEvents } from "../src/lib/events.js";
import { clearKeyringCache, KEYRING_LIMIT, KeyringFullError, mutateKeyring } from "../src/lib/keyring.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const key = generateSymmetricKey();
/** As long as those of the server and of createEvent. */
const token = (n: number) => String(n).padStart(43, "x");
const held = (n: number, more = {}) => ({
  eventId: id(n),
  viewToken: token(n),
  editToken: token(n),
  eventKey: key,
  addedAt: "2027-01-01T00:00:00.000Z",
  ...more,
});

let session: Session;
let server: ReturnType<typeof keyringServer>;
/** The sizes of the batches that were asked for. */
const batches = () =>
  server.requests.filter((r) => r.url === "/api/events/batch-read").map((r) => JSON.parse(r.body).events.length);

function start(count: number, more: object[] = []) {
  clearKeyringCache();
  const entries = Array.from({ length: count }, (_, n) => held(n));
  server = keyringServer(session, { entries: [...entries, ...more] });
  for (let n = 0; n < count; n++) server.events.set(id(n), encryptEnvelope({ title: `Item ${n}` }, key, "event"));
  vi.stubGlobal("fetch", vi.fn(server.fetch));
}

beforeEach(() => {
  localStorage.clear();
  session = testSession();
  saveSession(session);
});
afterEach(() => vi.unstubAllGlobals());

describe("many items", () => {
  it.each([
    [500, [500]],
    [501, [500, 1]],
    [1200, [500, 500, 200]],
  ])("loads all of %i", async (count, expected) => {
    start(count);
    const { events, unreadable } = await listEvents(session);
    expect(new Set(events.map((e) => e.title)).size).toBe(count);
    expect(events).toHaveLength(count);
    expect(unreadable).toEqual([]);
    expect(batches()).toEqual(expected);
  });

  it("shows an item once that has entries in two batches", async () => {
    start(600, [held(0, { viewToken: token(9999), editToken: undefined })]);
    const { events } = await listEvents(session);
    expect(events).toHaveLength(600);
    expect(events.find((e) => e.id === id(0))!.canEdit).toBe(true);
  });

  it("shows the last synced copy, and not a part, when the second batch fails", async () => {
    start(501);
    saveEventCache(session.userId, [{ id: id(7), title: "From the last time", canEdit: true }]);
    let asked = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/events/batch-read" && ++asked % 2 === 0) throw new TypeError("Failed to fetch");
      return server.fetch(url, init);
    }));
    const Harness = () => <Schedule session={session} data={useEvents(session)} />;
    render(<Harness />);
    expect(await screen.findByText(/offline/i)).toBeInTheDocument();
    await waitFor(() => expect(asked).toBe(2));
    const goals = within(screen.getByRole("list", { name: "Goals" }));
    expect(goals.getAllByRole("listitem")).toHaveLength(1);
    expect(goals.getByRole("button", { name: "From the last time" })).toBeInTheDocument();
  });
});

describe("a full keyring", () => {
  const sizeWith = (count: number) => {
    const entries = Array.from({ length: count }, (_, n) => held(n));
    return encryptEnvelope({ entries }, session.encryptionKey, "keyring").ciphertext.length;
  };

  it("holds about 3,000 items, and says so when there is no room", async () => {
    const perItem = (sizeWith(200) - sizeWith(100)) / 100;
    const most = Math.floor(KEYRING_LIMIT / perItem);
    expect(most).toBeGreaterThan(2900);
    expect(most).toBeLessThan(3100);

    start(1, Array.from({ length: most - 1 }, (_, n) => held(n + 1)));
    const before = JSON.stringify(server.contents());
    await expect(createEvent(session, { title: "One more" })).rejects.toThrow(KeyringFullError);
    // Neither saved nor left behind on the server.
    expect(JSON.stringify(server.contents())).toBe(before);
    expect(server.events.size).toBe(1);

    await deleteEvent(session, id(0));
    await createEvent(session, { title: "One more" });
    expect(server.contents().entries).toHaveLength(most);
    const put = server.requests.filter((r) => r.url === "/api/keyring" && r.method === "PUT").at(-1)!;
    expect(put.body.length).toBeLessThan(1024 * 1024);
  });

  it("can be made smaller when it is over the limit already, and not larger", async () => {
    const perItem = (sizeWith(200) - sizeWith(100)) / 100;
    const most = Math.floor(KEYRING_LIMIT / perItem);
    // As an earlier version could save it: within the server's limit.
    start(2, Array.from({ length: most - 1 }, (_, n) => held(n + 2)));
    expect(sizeWith(most + 1)).toBeGreaterThan(KEYRING_LIMIT);
    expect(sizeWith(most + 1)).toBeLessThanOrEqual(MAX_KEYRING_CIPHERTEXT);
    await expect(createEvent(session, { title: "One more" })).rejects.toThrow(KeyringFullError);
    // The same size is fine too.
    await mutateKeyring(session, (entries) => [...entries].reverse());
    await deleteEvent(session, id(0));
    await deleteEvent(session, id(1));
    expect(server.contents().entries).toHaveLength(most - 1);
  });
});
