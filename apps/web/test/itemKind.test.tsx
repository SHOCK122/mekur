import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  decryptEnvelope,
  encryptEnvelope,
  generateKeyPair,
  generateSymmetricKey,
  sealToRecipient,
} from "@schedule-app/crypto";
import { App } from "../src/App.js";
import {
  acceptSharedEvent,
  createEvent,
  deleteEvent,
  encodeShareCode,
  leaveEvent,
  listEvents,
  redeemShareCode,
  updateEvent,
} from "../src/lib/events.js";
import { clearKeyringCache, findEntry } from "../src/lib/keyring.js";
import type { Session } from "../src/lib/session.js";
import { acceptInvitation, readInbox } from "../src/lib/social.js";
import { testSession } from "./testSession.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const start = new Date(Date.now() - 3_600_000).toISOString();
const keys = [generateSymmetricKey(), generateSymmetricKey(), generateSymmetricKey()];
const event = (n: number) => ({ eventId: id(n), viewToken: `v${n}`, editToken: `e${n}`, eventKey: keys[n]!, addedAt: "x" });

/** Entries only a later version understands: the usual form with fields of
 * its own, the id of an event also held, no id at all, and an odd kind. */
const later = [
  { ...event(0), eventId: id(9), itemKind: "goal", colour: { deep: [1] } },
  { ...event(1), itemKind: "checkoffs", pointer: "p" },
  { itemKind: "tag-file", where: "elsewhere" },
  { ...event(0), eventId: id(8), itemKind: null },
];

let session: Session;
let state: { keyring: unknown; version: number };
let messages: unknown[];
let mock: ReturnType<typeof vi.fn>;
/** Runs once, just before a keyring save arrives. */
let beforeSave: (() => void) | null;

const read = () => decryptEnvelope<{ entries: unknown[] }>(state.keyring as never, session.encryptionKey).entries;
const write = (entries: unknown[]) => {
  state = { keyring: encryptEnvelope({ entries }, session.encryptionKey, "keyring"), version: state.version + 1 };
};

beforeEach(() => {
  localStorage.clear();
  clearKeyringCache();
  session = testSession();
  state = { keyring: null, version: 0 };
  messages = [];
  beforeSave = null;
  write([event(1), ...later]);
  const reply = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body });
  const record = (n: number) => ({
    id: id(n),
    updatedAt: "2026-01-01T00:00:00.000Z",
    envelope: encryptEnvelope({ title: `Event ${n}`, startTime: start }, keys[n]!, "event"),
  });
  mock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    if (url === "/api/keyring" && method === "GET") return reply(200, state);
    if (url === "/api/keyring") {
      beforeSave?.();
      beforeSave = null;
      if (body.expectedVersion !== state.version) return reply(409, { error: "conflict" });
      state = { keyring: body.envelope, version: state.version + 1 };
      return reply(200, { version: state.version });
    }
    if (url === "/api/events/batch-read") {
      const asked = (body.events as { eventId: string }[]).map((e) => e.eventId);
      return reply(200, { events: [0, 1, 2].filter((n) => asked.includes(id(n))).map(record) });
    }
    if (url === "/api/events") return reply(201, { event: { id: id(0) }, viewToken: "v0", editToken: "e0" });
    if (url.startsWith("/api/events/")) return reply(200, { event: record(Number(url.slice(-1))) });
    if (url === "/api/inbox") return reply(200, { messages });
    if (url.startsWith("/api/inbox/")) return reply(204);
    if (url === "/api/friend-code") return reply(200, { friendCode: { code: "ABCD2345", createdAt: "x" } });
    throw new Error(`unexpected request: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", mock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const requested = () =>
  mock.mock.calls
    .filter(([url]) => url === "/api/events/batch-read")
    .flatMap(([, init]) => JSON.parse(init.body).events.map((e: { eventId: string }) => e.eventId));
const shared = { eventId: id(2), viewToken: "v2", eventKey: keys[2]! };
const bob = generateKeyPair();
const invitation = (more: object) => ({
  id: "msg-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  envelope: sealToRecipient(
    { kind: "event-invite", ...shared, viaCode: false, fromDisplayName: "Bob", fromUsername: "bob", ...more },
    session.identityPublicKey,
    bob
  ),
});

describe("keyring entries of a kind this version doesn't know", () => {
  it("aren't requested, shown or listed as unreadable", async () => {
    const { events, unreadable } = await listEvents(session);
    expect(events.map((e) => e.id)).toEqual([id(1)]);
    expect(unreadable).toEqual([]);
    expect(requested()).toEqual([id(1)]);
    expect(await findEntry(session, id(9))).toBeNull();
    expect(await findEntry(session, id(1))).toEqual(event(1));
  });

  it("are kept with all their fields by everything that saves the keyring", async () => {
    await createEvent(session, { title: "New", startTime: start });
    expect(read().slice(1, 5)).toEqual(later);
    // A new event has no kind, so older versions read it as before.
    expect(read()[5]).not.toHaveProperty("itemKind");
    await acceptSharedEvent(session, shared);
    expect(read()).toHaveLength(7);
    const [mine] = (await listEvents(session)).events.filter((e) => e.id === id(1));
    await updateEvent(session, mine!, { title: "Renamed" });
    // The same id as an entry of another kind: only the event's goes.
    await leaveEvent(session, id(1));
    await deleteEvent(session, id(0));
    await leaveEvent(session, id(2));
    expect(read()).toEqual(later);
    await leaveEvent(session, id(9));
    expect(read()).toEqual(later);
  });

  it("are kept when another device adds one while this one saves", async () => {
    const newest = { itemKind: "newest", n: 1 };
    beforeSave = () => write([...read(), newest]);
    await acceptSharedEvent(session, shared);
    expect(read()).toEqual([event(1), ...later, newest, expect.objectContaining(shared)]);
  });
});

describe("invitations and codes of a kind this version doesn't know", () => {
  it.each(["goal", null, 7])("stores nothing for a code (%j), and says to update", async (itemKind) => {
    const before = state;
    // Nothing else in it has to be as this version expects.
    for (const payload of [{ ...shared, itemKind }, { itemKind, other: true }]) {
      await expect(redeemShareCode(session, encodeShareCode(payload as never))).rejects.toThrow(/update the app/i);
    }
    expect(state).toBe(before);
  });

  it("keeps the invitation and refuses to accept it", async () => {
    const before = state;
    messages = [
      invitation({ itemKind: "goal" }),
      invitation({ itemKind: "goal", eventId: 5, eventKey: undefined, fromDisplayName: {}, viaCode: "?" }),
    ];
    const { invitations, unreadable } = await readInbox(session);
    expect(unreadable).toEqual([]);
    expect(invitations.map((i) => [i.payload, i.from.fromDisplayName, i.from.viaCode])).toEqual([
      [null, "Bob", false],
      [null, undefined, true],
    ]);
    await expect(acceptInvitation(session, invitations[0]!)).rejects.toThrow(/update the app/i);
    expect(state).toBe(before);
    expect(mock.mock.calls.some(([url]) => String(url).startsWith("/api/inbox/"))).toBe(false);
  });

  it("says so in the app, and still lets it be rejected", async () => {
    messages = [invitation({ itemKind: "goal" })];
    localStorage.setItem("schedule-app:session", JSON.stringify(session));
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText(/^Bob invited you to something this version/)).toHaveTextContent(/reload the page/i);
    expect(screen.queryByRole("button", { name: "Accept" })).not.toBeInTheDocument();
    expect(screen.queryByText(/can’t be displayed/)).not.toBeInTheDocument();
    messages = [];
    await user.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(screen.getByText("Invitation rejected.")).toBeInTheDocument());
  });
});
