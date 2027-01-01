import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { encryptEnvelope, generateKeyPair, generateSymmetricKey, sealToRecipient, type KeyPair } from "@schedule-app/crypto";
import { AppHeader } from "../src/components/AppHeader.js";
import type { Session } from "../src/lib/session.js";
import { testSession } from "./testSession.js";

let session: Session;
let bob: KeyPair;
const eventKey = generateSymmetricKey();

beforeEach(() => {
  localStorage.clear();
  session = testSession();
  bob = generateKeyPair();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Builds an inbox message the way sendInvite does: sealed to this
 * session, from Bob unless told the invite is anonymous. */
function inviteMessage(overrides: Record<string, unknown> = {}, sender: KeyPair | undefined = bob) {
  return {
    id: "msg-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    envelope: sealToRecipient(
      {
        kind: "event-invite",
        eventId: "00000000-0000-4000-8000-0000000000e1",
        viewToken: "vt",
        eventKey,
        viaCode: false,
        fromDisplayName: "Bob",
        fromUsername: "bob",
        ...overrides,
      },
      session.identityPublicKey,
      sender
    ),
  };
}

function stubServer(messages: unknown[] = []) {
  const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/friend-code" && (init?.method ?? "GET") === "GET") {
      return { ok: true, status: 200, json: async () => ({ friendCode: { code: "ABCD2345", createdAt: "x" } }) };
    }
    if (url === "/api/friend-code/rotate") {
      return { ok: true, status: 200, json: async () => ({ friendCode: { code: "ZZZZ9999", createdAt: "x" } }) };
    }
    if (url === "/api/inbox" && (init?.method ?? "GET") === "GET") {
      return { ok: true, status: 200, json: async () => ({ messages }) };
    }
    if (url.startsWith("/api/inbox/")) {
      return { ok: true, status: 204, json: async () => ({}) };
    }
    if (url.startsWith("/api/events/")) {
      const envelope = encryptEnvelope({ title: "Offsite" }, eventKey, "event");
      return { ok: true, status: 200, json: async () => ({ event: { id: "x", envelope } }) };
    }
    if (url === "/api/keyring") {
      return { ok: true, status: 200, json: async () => ({ keyring: null, version: 0 }) };
    }
    throw new Error("unexpected " + url);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("AppHeader", () => {
  it("shows who is signed in and offers sign out", async () => {
    stubServer();
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    expect(screen.getByText("ada")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign out/i })).toBeInTheDocument();
  }, 20_000);

  it("reveals the one-time invite code and can replace it", async () => {
    stubServer();
    const user = userEvent.setup();
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);

    await user.click(screen.getByRole("button", { name: /invite code/i }));
    await waitFor(() => expect(screen.getByText("ABCD2345")).toBeInTheDocument());
    // The single-use nature must be stated, not assumed -- someone sharing
    // a code needs to know it stops working after one use.
    expect(screen.getByText(/single use/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /replace this code/i }));
    await waitFor(() => expect(screen.getByText("ZZZZ9999")).toBeInTheDocument());
  }, 20_000);

  it("lists an invitation and can accept it", async () => {
    const fetchMock = stubServer([inviteMessage()]);
    const onAccepted = vi.fn();
    const user = userEvent.setup();
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={onAccepted} />);

    await waitFor(() => expect(screen.getByText(/Bob invited you/i)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /^accept$/i }));

    // Accepting must record the capability in the keyring, or the event is
    // unreachable despite having been accepted.
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => c[0] === "/api/keyring" && c[1]?.method === "PUT")).toBe(true)
    );
    expect(onAccepted).toHaveBeenCalled();
  }, 20_000);

  // Regression (#88): the pressed button goes away, which left focus on <body>.
  it.each([
    { choice: "Accept", says: "Event added to your schedule." },
    { choice: "Reject", says: "Invitation rejected." },
    { choice: "Add connection", says: "Bob added to your connections." },
    { choice: "Block", says: "Bob blocked." },
  ])("confirms '$choice' and moves focus to the confirmation", async ({ choice, says }) => {
    const messages = [inviteMessage()];
    const fetchMock = stubServer(messages);
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") messages.length = 0;
      return answer(url, init);
    });
    const user = userEvent.setup();
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    await user.click(await screen.findByRole("button", { name: choice }));
    expect(await screen.findByRole("status")).toHaveTextContent(says);
    expect(screen.queryByRole("button", { name: choice })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveFocus();
  });

  it("keeps focus on the button when accepting fails", async () => {
    const fetchMock = stubServer([inviteMessage()]);
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/keyring") throw new Error("offline");
      return answer(url, init);
    });
    const user = userEvent.setup();
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Accept" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept" })).toHaveFocus();
  });

  it("doesn't confirm a connection the browser couldn't store", async () => {
    stubServer([inviteMessage()]);
    const user = userEvent.setup();
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    const add = await screen.findByRole("button", { name: "Add connection" });
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    await user.click(add);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save that in this browser");
    full.mockRestore();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(add).toHaveFocus();
  });

  it("offers connect and block for a named invite", async () => {
    stubServer([inviteMessage()]);
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText(/Bob invited you/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /add connection/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Block" })).toBeInTheDocument();
  }, 20_000);

  it("never offers connect or block for an anonymous code invite", async () => {
    // The code exists precisely so no lasting identity is exchanged. There
    // is nothing stable to connect to, and offering it would imply the
    // sender is identifiable when they deliberately are not.
    stubServer([
      inviteMessage({ viaCode: true, fromDisplayName: undefined, fromUsername: undefined }, undefined),
    ]);
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);

    await waitFor(() => expect(screen.getByText(/someone invited you/i)).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /add connection/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Block" })).not.toBeInTheDocument();
    // And it must not name anyone.
    expect(screen.queryByText(/Bob/)).not.toBeInTheDocument();
  }, 20_000);

  it("hides invitations from a blocked sender, filtering client-side", async () => {
    localStorage.setItem(
      `schedule-app:connections:${session.userId}`,
      JSON.stringify([{ publicKey: bob.publicKey, displayName: "Bob", state: "blocked" }])
    );
    stubServer([inviteMessage()]);
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);

    await waitFor(() => expect(screen.getByText("ada")).toBeInTheDocument());
    // The server can't filter for us -- it doesn't know who contacts whom --
    // so this has to happen here.
    expect(screen.queryByText(/Bob invited you/i)).not.toBeInTheDocument();
  }, 20_000);

  it("keeps blocking someone who renames themselves, because blocks follow the verified key", async () => {
    localStorage.setItem(
      `schedule-app:connections:${session.userId}`,
      JSON.stringify([{ publicKey: bob.publicKey, displayName: "Bob", state: "blocked" }])
    );
    stubServer([inviteMessage({ fromDisplayName: "Definitely not Bob", fromUsername: "notbob" })]);
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText("ada")).toBeInTheDocument());
    expect(screen.queryByText(/invited you/i)).not.toBeInTheDocument();
  });

  it("shows a saved connection's name rather than the self-described one", async () => {
    localStorage.setItem(
      `schedule-app:connections:${session.userId}`,
      JSON.stringify([{ publicKey: bob.publicKey, displayName: "Bob from work", state: "connected" }])
    );
    stubServer([inviteMessage({ fromDisplayName: "Someone Important" })]);
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText(/Bob from work invited you/i)).toBeInTheDocument());
    // Already a connection, so don't offer to add them again.
    expect(screen.queryByRole("button", { name: /add connection/i })).not.toBeInTheDocument();
  });

  it("drops an invite whose claimed sender doesn't verify", async () => {
    const mallory = generateKeyPair();
    // Mallory claims to be Bob's key but can only sign with her own.
    stubServer([inviteMessage({}, { publicKey: bob.publicKey, secretKey: mallory.secretKey })]);
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText("ada")).toBeInTheDocument());
    expect(screen.queryByText(/invited you/i)).not.toBeInTheDocument();
  });

  describe("blocking", () => {
    const eve = generateKeyPair();
    const from = (id: string, sender: KeyPair, name: string) => ({
      ...inviteMessage({ fromDisplayName: name, fromUsername: name.toLowerCase(), title: `${name}'s party` }, sender),
      id,
    });
    /** Bob has sent two, and Eve one. */
    function inbox(more: { id: string }[] = []) {
      let left = [from("bob-1", bob, "Bob"), from("bob-2", bob, "Bob"), from("eve-1", eve, "Eve"), ...more];
      const answer = stubServer().getMockImplementation()!;
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (url === "/api/inbox") return { ok: true, status: 200, json: async () => ({ messages: left }) };
        if (init?.method === "DELETE") left = left.filter((m) => url !== `/api/inbox/${m.id}`);
        return answer(url, init);
      });
      return { ids: () => left.map((m) => m.id) };
    }
    const connections = () => JSON.parse(localStorage.getItem(`schedule-app:connections:${session.userId}`) ?? "[]");
    const open = () => render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
    const button = (name: string) => screen.getByRole("button", { name });
    const blockBob = async () => userEvent.click((await screen.findAllByRole("button", { name: /^Block Bob/ }))[0]!);

    it("hides what they sent at once, and keeps it for as long as it can be undone", async () => {
      const unknown = { ...from("bob-3", bob, "Bob"), createdAt: new Date().toISOString(), envelope: sealToRecipient({ kind: "newer" }, session.identityPublicKey, bob) };
      const server = inbox([unknown]);
      open();
      await blockBob();
      expect(await screen.findByRole("status")).toHaveTextContent("Bob blocked.");
      expect(connections()).toEqual([expect.objectContaining({ publicKey: bob.publicKey, state: "blocked" })]);
      expect(screen.getByRole("heading", { name: "1 invitation" })).toBeInTheDocument();
      expect(server.ids()).toEqual(["bob-1", "bob-2", "eve-1", "bob-3"]);
      // Right after the message, which has the focus.
      expect(screen.getByRole("status")).toHaveFocus();
      await userEvent.tab();
      expect(button("Undo blocking Bob")).toHaveFocus();

      await userEvent.click(button("Reject Eve's party"));
      expect(await screen.findByText("Invitation rejected.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
      expect(server.ids()).toEqual([]);
    });

    it("can be undone, which brings back what they sent", async () => {
      const server = inbox();
      open();
      await blockBob();
      await userEvent.click(await screen.findByRole("button", { name: "Undo blocking Bob" }));
      expect(await screen.findByText("Bob is no longer blocked.")).toHaveFocus();
      expect(connections()).toEqual([]);
      expect(server.ids()).toEqual(["bob-1", "bob-2", "eve-1"]);
      expect(screen.getByRole("heading", { name: "3 invitations" })).toBeInTheDocument();
    });

    it("of a second person ends the undo of the first", async () => {
      const server = inbox();
      open();
      await blockBob();
      await screen.findByRole("button", { name: "Undo blocking Bob" });
      await userEvent.click(button("Block Eve, who sent Eve's party"));
      expect(await screen.findByRole("button", { name: "Undo blocking Eve" })).toBeInTheDocument();
      expect(server.ids()).toEqual(["eve-1"]);
      expect(connections()).toHaveLength(2);
    });

    it("is finished the next time the app opens", async () => {
      const server = inbox();
      const { unmount } = open();
      await blockBob();
      await screen.findByRole("button", { name: "Undo blocking Bob" });
      unmount();
      open();
      await waitFor(() => expect(server.ids()).toEqual(["eve-1"]));
    });

    it("keeps offering the undo when the browser can't save it", async () => {
      inbox();
      open();
      await blockBob();
      const undo = await screen.findByRole("button", { name: "Undo blocking Bob" });
      const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
      await userEvent.click(undo);
      expect(await screen.findByRole("alert")).toHaveTextContent("Could not save that in this browser");
      full.mockRestore();
      expect(undo).toBeInTheDocument();
      await userEvent.click(undo);
      expect(await screen.findByText("Bob is no longer blocked.")).toBeInTheDocument();
    });

    it("can be taken back later, from a list", async () => {
      localStorage.setItem(
        `schedule-app:connections:${session.userId}`,
        JSON.stringify([
          { publicKey: eve.publicKey, displayName: "Eve", state: "blocked" },
          { publicKey: bob.publicKey, displayName: "Bob", state: "blocked" },
          { publicKey: generateKeyPair().publicKey, displayName: "Mia", state: "connected" },
        ])
      );
      stubServer();
      open();
      expect(screen.queryByRole("region", { name: "Blocked people" })).toBeNull();
      await userEvent.click(button("Blocked people"));
      const list = screen.getByRole("region", { name: "Blocked people" });
      expect(list).toHaveTextContent(/kept on this device only/);
      expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["BobUnblock", "EveUnblock"]);
      await userEvent.click(button("Unblock Bob"));
      expect(await within(list).findByText("Bob is no longer blocked.")).toHaveFocus();
      await userEvent.tab();
      expect(button("Unblock Eve")).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      expect(await within(list).findByText("Eve is no longer blocked.")).toHaveFocus();
      expect(list).toHaveTextContent(/^Nobody is blocked\./);
      expect(connections()).toEqual([expect.objectContaining({ displayName: "Mia" })]);
    });

    it("can be taken back from the list while it can still be undone", async () => {
      const server = inbox();
      open();
      await blockBob();
      await screen.findByRole("button", { name: "Undo blocking Bob" });
      await userEvent.click(button("Blocked people"));
      await userEvent.click(button("Unblock Bob"));
      expect(await screen.findByText("Bob is no longer blocked.")).toHaveFocus();
      expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
      expect(screen.getByRole("heading", { name: "3 invitations" })).toBeInTheDocument();
      expect(server.ids()).toHaveLength(3);
    });
  });

  it("deletes invites from blocked senders and unreadable messages, so they can't fill the inbox", async () => {
    // Hidden messages still count toward the server's 200-message inbox cap;
    // left in place, a blocked sender could push real invites out of view.
    localStorage.setItem(
      `schedule-app:connections:${session.userId}`,
      JSON.stringify([{ publicKey: bob.publicKey, displayName: "Bob", state: "blocked" }])
    );
    const garbage = { ...inviteMessage(), id: "msg-garbage" };
    garbage.envelope = sealToRecipient("not for you", generateKeyPair().publicKey);
    const fetchMock = stubServer([inviteMessage(), garbage]);
    render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);

    const deleted = () =>
      fetchMock.mock.calls.filter((c) => c[1]?.method === "DELETE").map((c) => c[0]).sort();
    await waitFor(() => expect(deleted()).toEqual(["/api/inbox/msg-1", "/api/inbox/msg-garbage"]));
    expect(screen.queryByText(/invited you/i)).not.toBeInTheDocument();
  });

  describe("messages of a kind this version doesn't know", () => {
    const DAY = 24 * 3_600_000;
    const now = Date.now();
    const unknown = (n: number, daysAgo = 0, sender?: KeyPair) => ({
      id: `unknown-${n}`,
      createdAt: new Date(now - daysAgo * DAY - n).toISOString(),
      envelope: sealToRecipient({ kind: "dismissed", what: n }, session.identityPublicKey, sender),
    });
    /** An inbox as the server keeps it: newest first, at most 200 at once. */
    function inbox(messages: { id: string }[]) {
      const base = stubServer().getMockImplementation()!;
      let left = messages;
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/inbox") return { ok: true, status: 200, json: async () => ({ messages: left.slice(0, 200) }) };
        if (init?.method === "DELETE") left = left.filter((m) => url !== `/api/inbox/${m.id}`);
        return base(url, init);
      });
      vi.stubGlobal("fetch", fetchMock);
      return { ids: () => left.map((m) => m.id) };
    }
    const open = () => render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);

    it("stay and aren't shown, while what can't be opened goes", async () => {
      const garbage = { ...unknown(2), envelope: sealToRecipient({ kind: "dismissed" }, generateKeyPair().publicKey) };
      const nameless = { ...unknown(3), envelope: sealToRecipient({ what: 3 }, session.identityPublicKey) };
      const server = inbox([unknown(1, 0, bob), garbage, nameless, inviteMessage()]);
      open();
      expect(await screen.findByText("1 invitation")).toBeInTheDocument();
      await waitFor(() => expect(server.ids()).toEqual(["unknown-1", "msg-1"]));
    });

    it("go after 30 days, or when they are from someone who is blocked", async () => {
      localStorage.setItem(
        `schedule-app:connections:${session.userId}`,
        JSON.stringify([{ publicKey: bob.publicKey, displayName: "Bob", state: "blocked" }])
      );
      const server = inbox([unknown(1, 0, bob), unknown(2, 29), unknown(3, 31)]);
      open();
      await waitFor(() => expect(server.ids()).toEqual(["unknown-2"]));
    });

    it("never hide an invitation, however many there are", async () => {
      const server = inbox([...Array.from({ length: 230 }, (_, n) => unknown(n)), inviteMessage()]);
      open();
      expect(await screen.findByText(/Bob invited you/i)).toBeInTheDocument();
      // The newest 50, those that weren't looked at yet, and the invitation.
      expect(server.ids()).toHaveLength(50 + 30 + 1);
      expect(server.ids()[49]).toBe("unknown-49");
    });
  });

  describe("what an invitation is for", () => {
    const start = new Date(new Date().getFullYear(), 11, 26, 12, 0);
    const says = start.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const show = async (overrides: Record<string, unknown>) => {
      stubServer([inviteMessage(overrides)]);
      render(<AppHeader session={session} onLogout={() => {}} onEventsChanged={() => {}} />);
      return (await screen.findByText(/invited you to/)).textContent;
    };
    const buttons = () =>
      within(screen.getByRole("region", { name: "Invitations" })).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);

    it("is in the line, in the reader's own time, and in the name of each button", async () => {
      expect(await show({ title: "Picnic", startTime: start.toISOString() })).toBe(`Bob invited you to “Picnic”, ${says}`);
      expect(buttons()).toEqual([
        "Accept Picnic",
        "Reject Picnic",
        "Add connection with Bob, who sent Picnic",
        "Block Bob, who sent Picnic",
      ]);
    });

    it("goes with what is under it", async () => {
      const nested = [{ eventId: "00000000-0000-4000-8000-0000000000e2", viewToken: "v", eventKey, parent: "00000000-0000-4000-8000-0000000000e1" }];
      expect(await show({ title: "Picnic", startTime: start.toISOString(), nested })).toBe(`Bob invited you to “Picnic”, ${says}, and 1 item under it`);
    });

    it.each([
      ["has no title", { title: " ", startTime: start.toISOString() }, `Bob invited you to “Untitled event”, ${says}`],
      ["has no start", { title: "Learn to sew" }, "Bob invited you to “Learn to sew”"],
      ["has a start that can't be read", { title: "Picnic", startTime: "Saturday" }, "Bob invited you to “Picnic”"],
      ["has a title over several lines", { title: "Picnic\n\nReload the page" }, "Bob invited you to “Picnic Reload the page”"],
      ["has a title that is far too long", { title: "a".repeat(20_000) }, `Bob invited you to “${"a".repeat(99)}…”`],
    ])("is still said when it %s", async (_, overrides, text) => {
      expect(await show(overrides)).toBe(text);
    });

    it.each([
      ["is older", {}],
      ["has a title that isn't text", { title: { a: 1 }, startTime: start.toISOString() }],
      ["has a start and no title", { startTime: start.toISOString() }],
    ])("isn't said when the invitation %s", async (_, overrides) => {
      expect(await show(overrides)).toBe("Bob invited you to an event");
      expect(buttons()).toEqual(["Accept", "Reject", "Add connection", "Block"]);
    });

    it("isn't said for one by code, whose sender isn't known", async () => {
      expect(await show({ viaCode: true, title: "Read this", startTime: start.toISOString() })).toBe("Someone invited you to an event");
      expect(buttons()).toEqual(["Accept", "Reject"]);
    });
  });
});
