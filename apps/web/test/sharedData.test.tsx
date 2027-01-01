import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  decryptEnvelope,
  encryptEnvelope,
  generateKeyPair,
  generateSymmetricKey,
  sealToRecipient,
} from "@schedule-app/crypto";
import type { EventContent } from "@schedule-app/shared";
import { App } from "../src/App.js";
import { acceptSharedEvent, decodeShareCode, encodeShareCode, leaveEvent, listEvents } from "../src/lib/events.js";
import { loadConnections, readInbox } from "../src/lib/social.js";
import { clearKeyringCache, loadKeyring, type KeyringEntry } from "../src/lib/keyring.js";
import type { Session } from "../src/lib/session.js";
import { testSession } from "./testSession.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MAX_TOKEN = 128;
const soon = () => new Date(Date.now() - 3_600_000).toISOString();
/** One of every kind of value JSON can hold. */
const VALUES: unknown[] = [null, true, 7, -1, 1e300, "", "text", [], [null], ["text"], [{}], {}, { a: { b: 1 } }, { toString: 1 }];

interface StoredEvent {
  id: string;
  content: unknown;
  key: string;
  tokens: string[];
  updatedAt?: string;
}

let session: Session;

/** A server that checks requests as the real one does. */
function server(events: StoredEvent[], entries: unknown[], messages: unknown[] = []) {
  const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const state = { keyring: encryptEnvelope({ entries }, session.encryptionKey, "keyring"), version: 1 };
  const reply = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body });
  const record = (e: StoredEvent) => ({
    id: e.id,
    updatedAt: e.updatedAt ?? "2026-01-01T00:00:00.000Z",
    envelope: encryptEnvelope(e.content, e.key, "event"),
  });
  const saved: unknown[] = [];
  const mock = vi.fn().mockImplementation(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    if (url === "/api/keyring" && method === "GET") return reply(200, state);
    if (url === "/api/keyring") {
      state.keyring = body.envelope;
      return reply(200, { version: ++state.version });
    }
    if (url === "/api/events/batch-read") {
      const asked = body.events as { eventId: string; token: string }[];
      if (!asked.every((a) => guid.test(a.eventId) && a.token?.length > 0 && a.token.length <= MAX_TOKEN)) {
        return reply(400, { error: "Invalid request" });
      }
      const found = events.filter((e) =>
        asked.some((a) => a.eventId.toLowerCase() === e.id && e.tokens.includes(a.token))
      );
      return reply(200, { events: found.map(record) });
    }
    if (url.startsWith("/api/events/")) {
      const event = events.find((e) => url.endsWith(e.id));
      const token = (init.headers as Record<string, string>)["x-event-capability"]!;
      if (!event?.tokens.includes(token)) return reply(404, { error: "Not found" });
      if (method === "PUT") {
        event.content = decryptEnvelope(body.envelope, event.key);
        saved.push(event.content);
      }
      return reply(200, { event: record(event) });
    }
    if (url === "/api/inbox") return reply(200, { messages });
    if (url.startsWith("/api/inbox/")) return reply(204);
    if (url === "/api/friend-code") return reply(200, { friendCode: { code: "ABCD2345", createdAt: "x" } });
    throw new Error(`unexpected request: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  return { mock, saved };
}

function stored(n: number, content: unknown): StoredEvent {
  return { id: id(n), content, key: generateSymmetricKey(), tokens: [`view${n}`, `edit${n}`] };
}

function entryFor(event: StoredEvent, overrides: Partial<KeyringEntry> = {}): KeyringEntry {
  const [viewToken, editToken] = event.tokens as [string, string];
  return { eventId: event.id, viewToken, editToken, eventKey: event.key, addedAt: "2026-01-01", ...overrides };
}

function message(payload: unknown, n = 1) {
  return {
    id: `msg-${n}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    envelope: sealToRecipient(payload, session.identityPublicKey, generateKeyPair()),
  };
}

function invite(overrides: Record<string, unknown> = {}) {
  return {
    kind: "event-invite",
    eventId: id(1),
    viewToken: "view1",
    eventKey: generateSymmetricKey(),
    viaCode: false,
    fromDisplayName: "Bob",
    fromUsername: "bob",
    ...overrides,
  };
}

const entries = async () => (await loadKeyring(session)).entries.filter((entry) => entry.eventId !== "carry");

beforeEach(() => {
  localStorage.clear();
  clearKeyringCache();
  session = testSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("invitations and event codes", () => {
  it("lists only invitations in the expected form", async () => {
    const fields = ["eventId", "viewToken", "eventKey", "viaCode", "fromDisplayName", "fromUsername", "editToken"];
    // Only values that are wrong for every field.
    const wrong = VALUES.filter((v) => typeof v !== "string" && typeof v !== "boolean");
    const messages = fields.flatMap((field, f) =>
      wrong.map((value, v) => message(invite({ [field]: value }), 100 * (f + 1) + v))
    );
    const long = [
      message(invite({ viewToken: "a".repeat(MAX_TOKEN + 1) }), 1),
      message(invite({ fromDisplayName: "a".repeat(201) }), 2),
      message(invite({ eventId: "not-an-id" }), 3),
      message(invite({ eventKey: "c2hvcnQ=" }), 4),
      ...VALUES.map((value, v) => message(value, 10 + v)),
    ];
    server([], [], [...messages, ...long, message(invite(), 9999)]);
    const { invitations, unreadable } = await readInbox(session);
    expect(invitations.map((i) => i.messageId)).toEqual(["msg-9999"]);
    expect(unreadable).toHaveLength(messages.length + long.length);
  });

  it("ignores fields it doesn't know", async () => {
    server([], [], [message(invite({ namesKey: "later" }))]);
    const { invitations } = await readInbox(session);
    expect(invitations).toHaveLength(1);
    expect(invitations[0]!.payload).not.toHaveProperty("namesKey");
    const code = { eventId: id(1), viewToken: "view1", eventKey: generateSymmetricKey() };
    expect(decodeShareCode(encodeShareCode({ ...code, extra: 1 } as typeof code))).toEqual(code);
  });

  it("asks for a valid code in one message, whatever the code holds", () => {
    for (const value of [...VALUES, { eventId: id(1), viewToken: {}, eventKey: "x" }]) {
      expect(() => decodeShareCode(encodeShareCode(value as never))).toThrow(/valid event code/i);
    }
  });

  it("adds an event only when its token and key work", async () => {
    const event = stored(1, { title: "Offsite", startTime: soon() });
    server([event], []);
    const shared = { eventId: event.id, viewToken: "view1", eventKey: event.key };
    await expect(acceptSharedEvent(session, { ...shared, viewToken: "other" })).rejects.toThrow(/no longer/i);
    await expect(acceptSharedEvent(session, { ...shared, eventKey: generateSymmetricKey() })).rejects.toThrow(
      /no longer/i
    );
    expect(await entries()).toEqual([]);
    // An edit token that doesn't work is left out; the event can be viewed.
    await acceptSharedEvent(session, { ...shared, editToken: "other" });
    expect((await entries())[0]).toMatchObject(shared);
    expect((await entries())[0]!.editToken).toBeUndefined();
  });

  it("keeps one entry for each event", async () => {
    const event = stored(0xab, { title: "Mine", startTime: soon() });
    event.id = "00000000-0000-4000-8000-0000000000ab";
    event.tokens.push("another");
    const mine = { ...entryFor(event), later: "kept" };
    server([event], [mine]);
    const again = { eventId: event.id.toUpperCase(), viewToken: "another", eventKey: event.key };
    const code = decodeShareCode(encodeShareCode(again));
    await acceptSharedEvent(session, code);
    await acceptSharedEvent(session, { ...code, editToken: "another" });
    expect(await entries()).toEqual([mine]);
  });

  it("replaces only what no longer works, and adds a missing edit token", async () => {
    const event = stored(1, { title: "Offsite", startTime: soon() });
    server([event], [entryFor(event, { eventKey: generateSymmetricKey(), viewToken: "old", editToken: undefined })]);
    await acceptSharedEvent(session, {
      eventId: event.id,
      viewToken: "view1",
      editToken: "edit1",
      eventKey: event.key,
    });
    expect(await entries()).toEqual([entryFor(event)]);
  });

  it("changes nothing when the server can't be asked", async () => {
    const event = stored(1, { title: "Offsite", startTime: soon() });
    const mine = entryFor(event, { viewToken: "old" });
    const { mock } = server([event], [mine]);
    const answer = mock.getMockImplementation()!;
    mock.mockImplementation(async (url: string, init: RequestInit = {}) => {
      const headers = init.headers as Record<string, string> | undefined;
      if (headers?.["x-event-capability"] === "old") throw new TypeError("Failed to fetch");
      return answer(url, init);
    });
    const shared = { eventId: event.id, viewToken: "view1", eventKey: event.key };
    await expect(acceptSharedEvent(session, shared)).rejects.toThrow(/fetch/i);
    expect(await entries()).toEqual([mine]);
  });
});

describe("loading events", () => {
  it("loads entries in the expected form, and keeps the others", async () => {
    const event = stored(1, { title: "Offsite", startTime: soon() });
    const odd = [
      { ...entryFor(stored(2, {})), viewToken: "a".repeat(MAX_TOKEN + 1) },
      { ...entryFor(stored(3, {})), eventId: "not-an-id" },
      ...VALUES.map((value) => ({ ...entryFor(stored(4, {})), eventId: value })),
      ...VALUES.filter((v) => typeof v !== "string").map((value) => ({ ...entryFor(stored(5, {})), viewToken: value })),
    ];
    server([event], [...odd, entryFor(event)]);
    expect((await listEvents(session)).events.map((e) => e.title)).toEqual(["Offsite"]);
    const other = stored(6, { title: "Other", startTime: soon() });
    server([event, other], [...odd, entryFor(event)]);
    await acceptSharedEvent(session, { eventId: other.id, viewToken: "view6", eventKey: other.key });
    expect(await entries()).toHaveLength(odd.length + 2);
  });

  it("uses the entry that works when there are several for one event", async () => {
    const event = stored(0, { title: "Offsite", startTime: soon() });
    event.id = "00000000-0000-4000-8000-0000000000ab";
    const viewOnly = entryFor(event, { eventId: event.id.toUpperCase(), editToken: undefined });
    const broken = entryFor(event, { eventId: event.id.toUpperCase(), eventKey: generateSymmetricKey() });
    server([event], [broken, entryFor(event), viewOnly]);
    const { events } = await listEvents(session);
    expect(events).toEqual([expect.objectContaining({ id: event.id, canEdit: true })]);
    await leaveEvent(session, event.id);
    expect(await entries()).toEqual([]);
  });

  it("reads names in saved connections", () => {
    const connection = { publicKey: "key", displayName: "Bob", username: "bob", state: "blocked" };
    const key = `schedule-app:connections:${session.userId}`;
    for (const value of VALUES) {
      localStorage.setItem(key, JSON.stringify([value, { ...connection, displayName: value, username: value }]));
      const [read, ...rest] = loadConnections(session.userId);
      expect(rest).toEqual([]);
      expect(read).toMatchObject({ publicKey: "key", state: "blocked" });
      expect(typeof read!.displayName).toBe("string");
      expect(["string", "undefined"]).toContain(typeof read!.username);
      localStorage.setItem(key, JSON.stringify(value));
      expect(loadConnections(session.userId)).toEqual([]);
    }
  });
});

describe("in the app", () => {
  function open() {
    localStorage.setItem("schedule-app:session", JSON.stringify(session));
    return render(<App />);
  }

  it("shows the header and the schedule", async () => {
    const good = stored(1, { title: "Offsite", startTime: soon() });
    server([good], [entryFor(good)], [message(invite({ fromDisplayName: { a: 1 } }))]);
    open();
    expect((await screen.findAllByText("Offsite")).length).toBeGreaterThan(0);
    expect(screen.getByText("ada")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lists what can't be displayed, and removes it only after asking", async () => {
    const good = stored(1, { title: "Offsite", startTime: soon() });
    const noStart = stored(2, { title: "No start", startTime: "someday" });
    const otherKey = stored(3, { title: "Hidden", startTime: soon() });
    server(
      [good, noStart, otherKey],
      [entryFor(good), entryFor(noStart), entryFor(otherKey, { eventKey: generateSymmetricKey() })]
    );
    const user = userEvent.setup();
    open();
    const section = await screen.findByRole("region", { name: /2 events can’t be displayed/i });
    expect(within(section).getByText(/^Event last changed/)).toBeInTheDocument();
    await user.click(within(section).getByRole("button", { name: /remove no start/i }));
    const dialog = screen.getByRole("dialog", { name: "Remove event" });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await entries()).toHaveLength(3);
    await user.click(within(section).getByRole("button", { name: /remove no start/i }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    await screen.findByRole("region", { name: /1 event can’t be displayed/i });
    expect((await entries()).map((e) => e.eventId)).toEqual([good.id, otherKey.id]);
  });

  it("saves a renamed event without touching the fields it couldn't use", async () => {
    const content = { title: { a: 1 }, startTime: soon(), location: 5, important: "yes", later: { kept: true } };
    const event = stored(1, content);
    const { saved } = server([event], [entryFor(event)]);
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Untitled event" }));
    const title = await screen.findByLabelText("Title");
    await user.type(title, "Named");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({ title: "Named", startTime: content.startTime, location: 5, later: { kept: true } });
  });

  it("offers a way out when part of the page fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = stored(1, {});
    const { mock } = server([{ ...broken, updatedAt: "not a date" }], [entryFor(broken)]);
    const user = userEvent.setup();
    open();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/your schedule couldn’t be shown/i);
    expect(within(alert).getByRole("button", { name: "Reload" })).toBeInTheDocument();
    // The rest of the page still works, and nothing was reported.
    expect(screen.getByText("ada")).toBeInTheDocument();
    expect(mock.mock.calls.every((c) => /keyring|batch-read|inbox|friend-code/.test(c[0]))).toBe(true);
    await user.click(within(alert).getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
    expect(localStorage.getItem("schedule-app:session")).toBeNull();
  });
});
