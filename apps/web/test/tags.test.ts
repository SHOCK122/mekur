import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptEnvelope, generateSymmetricKey } from "@schedule-app/crypto";
import { createEvent, listEvents } from "../src/lib/events.js";
import type { TagDefinition } from "../src/lib/itemDetails.js";
import { addTag, changeItemTags, clearKeyringCache, deleteTag, renameTag } from "../src/lib/keyring.js";
import type { Session } from "../src/lib/session.js";
import { addTyped, DEFAULT_TAGS, draftChange, draftNames, MAX_TAG_NAME, nameProblem, NO_TAGS, tidyName } from "../src/lib/tags.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

const gym: TagDefinition = { id: "g", name: "Gym" };
const [work, life, birthdays] = DEFAULT_TAGS as [TagDefinition, TagDefinition, TagDefinition];

describe("names", () => {
  it("are trimmed, and have single spaces", () => {
    expect(tidyName("  day \n care ")).toBe("day care");
  });

  it("have a limit, counted in characters", () => {
    expect(nameProblem("🎂".repeat(MAX_TAG_NAME), [])).toBeNull();
    expect(nameProblem("a".repeat(MAX_TAG_NAME + 1), [])).toMatch(/at most 40/);
    expect(nameProblem(` ${"a".repeat(MAX_TAG_NAME)} `, [])).toBeNull();
  });

  it("have something to see in them", () => {
    for (const name of ["", "   ", "\u200b", "\u202e"]) expect(nameProblem(name, []), JSON.stringify(name)).toMatch(/a name/);
    for (const name of ["ا", "工作", "🎂", "#1"]) expect(nameProblem(name, []), name).toBeNull();
  });

  it("can't be another tag's in other capitals, width or accents' spelling", () => {
    for (const name of ["Gym", "GYM", " gym ", "ｇｙｍ"]) expect(nameProblem(name, [gym]), name).toMatch(/“Gym”/);
    expect(nameProblem("cafe\u0301", [{ id: "c", name: "Café" }])).toMatch(/“Café”/);
    // Its own may change only in capitals.
    expect(nameProblem("GYM", [gym], "g")).toBeNull();
  });
});

describe("a form's choice", () => {
  it("typing a tag that exists chooses that one", () => {
    expect(addTyped({ ...NO_TAGS, typed: "GYM" }, [gym])).toEqual({ draft: { ...NO_TAGS, chosen: ["g"] }, added: "Gym" });
    expect(addTyped({ ...NO_TAGS, created: ["Run"], typed: "run" }, [gym])).toMatchObject({ draft: { created: ["Run"], typed: "" } });
  });

  it("is saved as what changed, with a name that was typed and not added", () => {
    expect(draftChange(NO_TAGS, [gym])).toEqual({ change: null, draft: NO_TAGS });
    expect(draftChange({ chosen: ["a", "b"], created: [], typed: " Run " }, [gym], { ...NO_TAGS, chosen: ["b", "c"] })).toMatchObject({
      change: { add: ["a"], remove: ["c"], create: ["Run"] },
    });
    expect(draftChange({ ...NO_TAGS, typed: "x".repeat(99) }, [gym])).toHaveProperty("problem");
  });
});

describe("a choice that was saved", () => {
  it("counts tags made for it as chosen, once they are there", () => {
    const saved = { ...NO_TAGS, created: ["gym"] };
    expect(draftChange(saved, [gym], saved)).toMatchObject({ change: null, draft: { chosen: ["g"], created: [] } });
    expect(draftChange(NO_TAGS, [gym], saved)).toMatchObject({ change: { add: [], remove: ["g"], create: [] } });
    expect(draftNames({ ...saved, typed: " Run " }, [gym])).toEqual(["Gym", "Run"]);
  });
});

describe("in the keyring", () => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const key = generateSymmetricKey();
  let session: Session;
  let server: ReturnType<typeof keyringServer>;
  const held = (n: number, more = {}) => ({ eventId: id(n), viewToken: "v", eventKey: key, addedAt: "x", ...more });

  function start(entries: unknown[]) {
    clearKeyringCache();
    session = testSession();
    server = keyringServer(session, { entries });
    for (const n of [1, 2]) server.events.set(id(n), encryptEnvelope({ title: `Event ${n}` }, key, "event"));
    vi.stubGlobal("fetch", vi.fn(server.fetch));
  }
  const names = async () => (await listEvents(session)).tags.map((tag) => tag.name);
  /** The tags of an event, by name; an id that is no tag as "?". */
  const tagsOf = async (n: number) => {
    const { events, tags } = await listEvents(session);
    const ids = events.find((e) => e.id === id(n))!.privateDetails?.tags ?? [];
    return ids.map((tag) => tags.find((t) => t.id === tag)?.name ?? "?");
  };
  const nothing = { add: [], remove: [], create: [] };
  const elsewhereFirst = (change: (entries: any[]) => unknown[]) => {
    server.beforeWrite = () => {
      server.beforeWrite = () => {};
      server.elsewhere((contents) => ({ ...contents, entries: change(contents.entries) }));
    };
  };

  // Without an edit token: none of this needs one.
  beforeEach(() => start([held(1), held(2)]));
  afterEach(() => vi.unstubAllGlobals());

  it("the default tags are there without being stored, and can be used", async () => {
    expect(await names()).toEqual(["work", "life", "birthdays"]);
    await changeItemTags(session, id(1), { ...nothing, add: [work.id] });
    expect(await tagsOf(1)).toEqual(["work"]);
    expect(server.contents().entries).toHaveLength(2);
  });

  it("a deleted default doesn't come back, not even when all are", async () => {
    await deleteTag(session, life.id);
    expect(await names()).toEqual(["work", "birthdays"]);
    await addTag(session, "Gym");
    expect(await names()).toEqual(["work", "birthdays", "Gym"]);
    for (const { id: tag } of (await listEvents(session)).tags) await deleteTag(session, tag);
    expect(await names()).toEqual([]);
  });

  it("makes a new tag along with the item's, in one write", async () => {
    await changeItemTags(session, id(1), { add: [life.id], remove: [], create: ["Gym"] });
    expect(server.requests.filter((r) => r.method === "PUT")).toHaveLength(1);
    expect(await tagsOf(1)).toEqual(["life", "Gym"]);
    await changeItemTags(session, id(1), { ...nothing, remove: [life.id] });
    expect(await tagsOf(1)).toEqual(["Gym"]);
  });

  it("an event gets its tags in the write that adds it", async () => {
    const event = await createEvent(session, { title: "Swim" }, { add: [work.id], remove: [], create: ["Gym"] });
    expect(server.requests.filter((r) => r.url === "/api/keyring" && r.method === "PUT")).toHaveLength(1);
    const { events, tags } = await listEvents(session);
    expect(events.find((e) => e.id === event.id)!.privateDetails!.tags).toEqual([work.id, tags[3]!.id]);
    // Not in what others can read.
    expect(JSON.stringify(events.find((e) => e.id === event.id))).not.toContain("Gym");
  });

  it("two devices that make the same tag end up with one", async () => {
    elsewhereFirst((entries) => [...entries, { itemKind: "tags", eventId: "tags", tags: [work, gym] }]);
    await changeItemTags(session, id(1), { ...nothing, create: ["gym"] });
    expect(await names()).toEqual(["work", "Gym"]);
    expect(await tagsOf(1)).toEqual(["Gym"]);
  });

  it("a tag that another device deleted meanwhile isn't added", async () => {
    elsewhereFirst((entries) => [...entries, { itemKind: "tags", eventId: "tags", tags: [life] }]);
    await changeItemTags(session, id(1), { ...nothing, add: [work.id, life.id] });
    expect(await tagsOf(1)).toEqual(["life"]);
  });

  it("deleting a tag takes it off every item, and leaves the items and other kinds of entries", async () => {
    const other = { itemKind: "later", eventId: "x", details: { tags: [work.id] } };
    start([held(1, { details: { tags: [work.id, life.id], later: 1 } }), held(2, { details: { tags: [work.id] } }), other]);
    await deleteTag(session, work.id);
    expect(await tagsOf(1)).toEqual(["life"]);
    expect(await tagsOf(2)).toEqual([]);
    const { entries } = server.contents();
    expect(entries.slice(0, 3)).toEqual([held(1, { details: { tags: [life.id], later: 1 } }), held(2), other]);
  });

  it("refuses a rename to another tag's name, or of one that is gone", async () => {
    await renameTag(session, birthdays.id, " Parties ");
    expect(await names()).toEqual(["work", "life", "Parties"]);
    await expect(renameTag(session, birthdays.id, "WORK")).rejects.toThrow("“work”");
    await expect(renameTag(session, "gone", "New")).rejects.toThrow("deleted on another device");
    await expect(addTag(session, "Life")).rejects.toThrow("“life”");
    expect(await names()).toEqual(["work", "life", "Parties"]);
  });
});
