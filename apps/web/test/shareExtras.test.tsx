import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptEnvelope, encryptEnvelope, generateKeyPair, generateSymmetricKey, openSealed, sealToRecipient } from "@schedule-app/crypto";
import { Schedule } from "../src/components/Schedule.js";
import { ShareEvent } from "../src/components/ShareEvent.js";
import { readEventContent, storedContent } from "../src/lib/eventContent.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { clearEventCaches } from "../src/lib/eventCache.js";
import { createShareCode, decodeShareCode, listEvents, updateEvent, type DecryptedEvent } from "../src/lib/events.js";
import { clearKeyringCache, KEYRING_LIMIT } from "../src/lib/keyring.js";
import { mergeChanges } from "../src/lib/mergeChanges.js";
import { placedOf, treeOf, underShared } from "../src/lib/nesting.js";
import type { Session } from "../src/lib/session.js";
import { acceptInvitation, readInbox } from "../src/lib/social.js";
import { isHidden, loadHiddenTags, NO_TAG, saveHiddenTags, unsharedNames, withSharedTags } from "../src/lib/tags.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const key = generateSymmetricKey();
const held = (n: number, details?: object, more = {}) => ({
  eventId: id(n),
  viewToken: `view-${n}`,
  editToken: `edit-${n}`,
  eventKey: key,
  addedAt: "x",
  ...(details ? { details } : {}),
  ...more,
});
const work = { id: "t-work", name: "SECRET-WORK" };
const tagsEntry = (tags: object[]) => ({ itemKind: "tags", eventId: "tags", tags });

let session: Session;
let server: ReturnType<typeof keyringServer>;
const guest = generateKeyPair();
/** What the recipient's inbox has. */
let inbox: { id: string; envelope: unknown; createdAt: string }[];

function start(entries: unknown[], items: Record<number, object> = {}) {
  clearKeyringCache();
  server = keyringServer(session, { entries });
  for (const entry of entries as { eventId: string; itemKind?: string }[]) {
    if (entry.itemKind) continue;
    const n = Number(entry.eventId.slice(-12));
    server.events.set(entry.eventId, encryptEnvelope({ title: `Item ${n}`, ...items[n] }, key, "event"));
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/tags/resolve") {
        return { ok: true, status: 200, json: async () => ({ target: { userId: id(99), publicKey: guest.publicKey, displayName: "Bo", viaCode: false } }) };
      }
      if (url === "/api/inbox") return { ok: true, status: 200, json: async () => ({ messages: inbox }) };
      return server.fetch(url, init);
    })
  );
}
const delivered = () => {
  const request = server.requests.filter((r) => r.url === "/api/inbox/deliver").at(-1)!;
  return openSealed(JSON.parse(request.body).envelope, guest.secretKey).payload as Record<string, unknown>;
};
/** Puts an invitation in this account's inbox, and reads it. */
async function invited(nested: unknown, eventId = id(1)) {
  const invite = { kind: "event-invite", eventId, viewToken: "v", eventKey: key, viaCode: true, nested };
  inbox = [{ id: id(90), envelope: sealToRecipient(invite, session.identityPublicKey), createdAt: "2027-01-01T00:00:00.000Z" }];
  return (await readInbox(session)).invitations[0]!;
}
const nestedItem = (n: number, parent: number, more = {}) => ({
  eventId: id(n),
  viewToken: `v${n}`,
  eventKey: key,
  parent: id(parent),
  ...more,
});
const exists = (...ns: number[]) => {
  for (const n of ns) server.events.set(id(n), encryptEnvelope({ title: `Item ${n}` }, key, "event"));
};
/** What each item is under, by number. */
const arranged = async () => {
  const { parents } = treeOf(placedOf((await listEvents(session)).events));
  return Object.fromEntries([...parents].map(([child, parent]) => [Number(child.slice(-12)), Number(parent.slice(-12))]));
};
const share = async () => {
  const { events, tags } = await listEvents(session);
  render(<ShareEvent session={session} event={events.find((e) => e.id === id(1))!} events={events} tags={tags} onClose={() => {}} />);
};
const send = async () => {
  await userEvent.type(screen.getByLabelText(/username or one-time code/i), "bo");
  await userEvent.click(screen.getByRole("button", { name: "Send invitation" }));
  await screen.findByText(/^Invitation sent/);
};

beforeEach(() => {
  localStorage.clear();
  inbox = [];
  session = testSession();
});
afterEach(() => vi.unstubAllGlobals());

// Item 1 is under 8, has 2 and 3 under it, and 4 is under 3.
const family = [
  tagsEntry([work]),
  held(8),
  held(1, { parent: id(8), place: 0, tags: [work.id] }),
  held(2, { parent: id(1), place: 1 }),
  held(3, { parent: id(1), place: 0 }),
  held(4, { parent: id(3), place: 0 }),
  held(5),
];

describe("sending an invitation", () => {
  it("sends nothing about tags or nesting unless that is chosen", async () => {
    start(family);
    await share();
    expect(screen.getByRole("checkbox", { name: /also send/i })).not.toBeChecked();
    await send();
    expect(Object.keys(delivered()).sort()).toEqual(
      ["eventId", "eventKey", "fromDisplayName", "fromUsername", "kind", "pad", "title", "viaCode", "viewToken"].sort()
    );
    const code = decodeShareCode(await createShareCode(session, id(1)));
    const content = decryptEnvelope(server.events.get(id(1))!, key);
    for (const sent of [delivered(), code, content]) {
      for (const secret of [work.name, work.id, id(8), id(2), id(3), id(4)]) expect(JSON.stringify(sent)).not.toContain(secret);
    }
  });

  it("sends what is under it, for viewing, in order, and nothing readable to the server", async () => {
    start(family);
    await share();
    const choice = screen.getByRole("checkbox", { name: "Also send what is under it (3 items)" });
    expect(choice).toHaveAccessibleDescription(/Item 3.*Item 4.*Item 2/);
    await userEvent.click(choice);
    await send();
    expect(delivered().nested).toEqual([
      { eventId: id(3), viewToken: "view-3", eventKey: key, parent: id(1) },
      { eventId: id(4), viewToken: "view-4", eventKey: key, parent: id(3) },
      { eventId: id(2), viewToken: "view-2", eventKey: key, parent: id(1) },
    ]);
    expect(JSON.stringify(delivered())).not.toMatch(new RegExp(`edit-|${id(8)}|${id(5)}|place`));
    const { body } = server.requests.find((r) => r.url === "/api/inbox/deliver")!;
    expect(Object.keys(JSON.parse(body)).sort()).toEqual(["envelope", "recipientId"]);
    for (const secret of ["nested", "parent", "view-3", key, id(3)]) expect(body).not.toContain(secret);
  });

  it("leaves out what this person can only view, without the recipient being able to tell", async () => {
    start(family.map((entry) => ("eventId" in entry && entry.eventId === id(3) ? { ...entry, editToken: undefined } : entry)));
    const { events } = await listEvents(session);
    const under = underShared(events, id(1));
    expect(under.left).toEqual(["Item 3"]);
    expect(under.items.map(({ id, parent }) => [id, parent])).toEqual([[id(4), id(1)], [id(2), id(1)]]);
    await share();
    expect(screen.getByText(/can only view it: Item 3/)).toBeInTheDocument();
  });

  it("offers only what there is", async () => {
    start([held(1)]);
    await share();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Tags" })).toBeNull();
  });
});

describe("accepting what came along", () => {
  it("puts each under what it was under, in the same order", async () => {
    start([held(6)]);
    exists(1, 2, 3, 4);
    await acceptInvitation(session, await invited([nestedItem(3, 1), nestedItem(4, 3), nestedItem(2, 1)]));
    expect(await arranged()).toEqual({ 3: 1, 4: 3, 2: 1 });
    const { events } = await listEvents(session);
    expect(treeOf(placedOf(events)).children.get(id(1))).toEqual([id(3), id(2)]);
    expect(events.filter((e) => e.canEdit).map((e) => e.id)).toEqual([id(6)]);
  });

  it("closes the gap where one is gone, and says nothing of it", async () => {
    start([]);
    exists(1, 4);
    await acceptInvitation(session, await invited([nestedItem(3, 1), nestedItem(4, 3)]));
    expect(await arranged()).toEqual({ 4: 1 });
    expect(JSON.stringify(server.contents())).not.toContain(id(3));
  });

  it("leaves what this person has where they put it, and can be repeated", async () => {
    start([held(1), held(3, { parent: id(6), place: 0 }), held(6)]);
    exists(2, 4);
    const invitation = await invited([nestedItem(3, 1), nestedItem(4, 3), nestedItem(2, 1)]);
    await acceptInvitation(session, invitation);
    expect(await arranged()).toEqual({ 3: 6, 4: 3, 2: 1 });
    expect(server.contents().entries).toHaveLength(5);
    const before = JSON.stringify(server.contents());
    await acceptInvitation(session, invitation);
    expect(JSON.stringify(server.contents())).toBe(before);
  });

  it("replaces what no longer works for one already held", async () => {
    start([held(2, { tags: ["t"] }, { eventKey: generateSymmetricKey(), editToken: undefined })]);
    exists(1, 2);
    await acceptInvitation(session, await invited([nestedItem(2, 1)]));
    expect(server.contents().entries[0]).toMatchObject({ viewToken: "v2", eventKey: key, details: { tags: ["t"] } });
  });

  it("copes with circles, unknown parents, too many levels and items it can't use", async () => {
    start([]);
    exists(1, 2, 3, 4, 5, 6, 7, 8, 9);
    const invitation = await invited([
      null,
      "x",
      nestedItem(2, 3),
      nestedItem(3, 2),
      nestedItem(1, 2),
      nestedItem(4, 77),
      nestedItem(4, 2),
      nestedItem(5, 3),
      nestedItem(6, 5),
      nestedItem(7, 6),
      nestedItem(8, 1, { itemKind: "list" }),
      nestedItem(9, 1, { eventKey: "short" }),
    ]);
    expect(invitation.payload!.nested!.map((i) => Number(i.eventId.slice(-12)))).toEqual([2, 3, 4, 5, 6, 7]);
    await acceptInvitation(session, invitation);
    expect(await arranged()).toEqual({ 2: 1, 3: 2, 4: 1, 5: 3, 6: 5, 7: 5 });
  });

  it("isn't stopped by a list that isn't one", async () => {
    start([]);
    exists(1);
    for (const nested of ["x", {}, Array.from({ length: 101 }, (_, n) => nestedItem(n + 2, 1))]) {
      expect((await invited(nested)).payload).not.toHaveProperty("nested");
    }
  });

  it("refuses more than there is room for, before it changes anything", async () => {
    // Room for one more, and not for two.
    const size = (more: number) => Math.ceil((JSON.stringify({ entries: [held(100, { filler: "x".repeat(more) })] }).length + 16) / 3) * 4;
    start([held(100, { filler: "x".repeat(Math.floor(((KEYRING_LIMIT - size(0)) * 3) / 4) - 600) })]);
    exists(1, 2);
    const before = JSON.stringify(server.contents());
    await expect(acceptInvitation(session, await invited([nestedItem(2, 1)]))).rejects.toThrow(/full/);
    expect(JSON.stringify(server.contents())).toBe(before);
  });
});

describe("shared tags", () => {
  const own = [{ id: "a", name: "Work" }, { id: "b", name: "life" }];
  const item = (n: number, tags?: string[], ids?: string[]) => ({ id: id(n), tags, privateDetails: ids && { tags: ids } });

  it("are the person's own where the name is the same, and work with the filter", () => {
    const { tags, of } = withSharedTags(own, [item(1, ["work"]), item(2, ["Trip", "LIFE"], ["b"]), item(3), item(4, [" trip "])]);
    expect(tags.map((t) => t.name)).toEqual(["Work", "life", "Trip"]);
    const trip = tags[2]!.id;
    expect([1, 2, 3, 4].map((n) => of.get(id(n)))).toEqual([["a"], ["b", trip], [], [trip]]);
    const hidden = new Set([trip, "a"]);
    expect([1, 2, 3, 4].map((n) => isHidden(of.get(id(n)), hidden, tags))).toEqual([true, false, false, true]);
  });

  it("aren't offered again once shared", () => {
    expect(unsharedNames(item(1, ["WORK"], ["a", "b"]), own)).toEqual(["life"]);
  });

  it("are checked when read, and kept as stored", () => {
    const raw = { title: "x", tags: ["ok", 3, "", " ", "y".repeat(41), null] };
    const content = readEventContent(raw)!;
    expect(content.tags).toEqual(["ok"]);
    expect(storedContent(content, { title: "z" })).toEqual({ ...raw, title: "z" });
    for (const tags of ["x", {}, [], [1]]) expect(readEventContent({ title: "x", tags })!.tags).toBeUndefined();
    expect(readEventContent({ title: "x", tags: Array.from({ length: 80 }, (_, n) => `t${n}`) })!.tags).toHaveLength(50);
  });

  it("changed on two devices are refused rather than lost", () => {
    const base = { title: "x", tags: ["a"] };
    expect(() => mergeChanges(base, { tags: undefined }, { title: "x", tags: ["a", "b"] })).toThrow(/shared tags/);
  });

  it("stay when something else is changed", async () => {
    start([held(1)], { 1: { tags: ["trip"] } });
    await updateEvent(session, (await listEvents(session)).events[0] as DecryptedEvent, { title: "New" });
    expect(decryptEnvelope(server.events.get(id(1))!, key)).toEqual({ title: "New", tags: ["trip"] });
  });

  it("leave no name on the device after signing out, when they were hidden", () => {
    const hidden = ["a", NO_TAG, "shared:trip"];
    saveHiddenTags("u", hidden);
    expect(loadHiddenTags("u").sort()).toEqual([...hidden].sort());
    clearEventCaches();
    expect(JSON.stringify({ ...localStorage })).not.toContain("trip");
    expect(loadHiddenTags("u")).toEqual(["a", NO_TAG]);
  });
});

describe("the tags in the share dialog", () => {
  const Harness = () => <Schedule session={session} data={useEvents(session)} />;
  const open = async () => {
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: /^(?!Arrange ).*Item 1/ }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Share" }));
    return screen.findByRole("region", { name: "Tags" });
  };
  const stored = () => decryptEnvelope<Record<string, unknown>>(server.events.get(id(1))!, key).tags;

  it("are shared and made private again, and what someone else shared stays with this person", async () => {
    start([tagsEntry([work]), held(1, { tags: [work.id] })], { 1: { tags: ["trip"] } });
    const tags = await open();
    expect(tags).toHaveTextContent("Shared: trip.");
    expect(tags).toHaveTextContent("Making it private doesn’t undo that others have seen it.");
    expect(tags).toHaveTextContent(`Only you see: ${work.name}.`);
    await userEvent.click(within(tags).getByRole("button", { name: "Share this tag" }));
    expect(await within(tags).findByText("The tags are shared.")).toBeInTheDocument();
    expect(stored()).toEqual(["trip", work.name]);
    expect(tags).toHaveFocus();

    await userEvent.click(within(tags).getByRole("button", { name: "Make them private" }));
    expect(await within(tags).findByText("The tags are private again.")).toBeInTheDocument();
    expect(stored()).toBeUndefined();
    expect(tags).toHaveTextContent(`Only you see: ${work.name}, trip.`);
  });

  it("are shown on an item that can only be viewed, in the list and the filter", async () => {
    start([tagsEntry([]), held(1, undefined, { editToken: undefined })], { 1: { tags: ["trip"] } });
    render(<Harness />);
    const row = await screen.findByRole("button", { name: /^(?!Arrange ).*Item 1.*tag: ?trip/ });
    await userEvent.click(row);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Share" })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: /^Tags/ }));
    expect(within(dialog).getByText(/everyone who has this item sees its shared tags/i)).toHaveTextContent("trip");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("checkbox", { name: "trip" }));
    expect(screen.queryByRole("button", { name: /^(?!Arrange ).*Item 1/ })).toBeNull();
  });
});

describe("an event code", () => {
  it("comes with a warning that says what is true of it", async () => {
    start([held(1)]);
    await share();
    await userEvent.click(screen.getByRole("button", { name: "Create a shareable event code" }));
    const warning = await screen.findByText(/^Treat this like a password/);
    expect(warning).toHaveTextContent(/anyone they forward it to — can read the event\. It can’t be turned off yet\.$/);
    expect(document.body).not.toHaveTextContent(/revok/i);
  });
});
