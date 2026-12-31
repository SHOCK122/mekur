import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptEnvelope, generateSymmetricKey } from "@schedule-app/crypto";
import { leaveEvent, listEvents, type DecryptedEvent } from "../src/lib/events.js";
import { changeNesting, clearKeyringCache } from "../src/lib/keyring.js";
import { MAX_LEVELS, nestingAfter, nestRows, placedOf, treeOf, type NestingChange, type Placed } from "../src/lib/nesting.js";
import type { Session } from "../src/lib/session.js";
import { goalRows, localDay, taskRows, type ListRow } from "../src/lib/taskList.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

/** "a(b c(d))" for items under others, in order. */
function drawn(items: readonly Placed[]): string {
  const { parents, children } = treeOf(items);
  const draw = (id: string): string => id + (children.has(id) ? `(${children.get(id)!.map(draw).join(" ")})` : "");
  return items.filter(({ id }) => !parents.has(id)).map(({ id }) => draw(id)).join(" ");
}
const after = (items: Placed[], ...changes: NestingChange[]) =>
  changes.reduce((now, change) => {
    const moved = new Map(nestingAfter(now, change).map((item) => [item.id, item]));
    return now.filter(({ id }) => change.kind !== "gone" || id !== change.id).map((item) => moved.get(item.id) ?? item);
  }, items);
const alone = (ids: string) => ids.split("").map((id) => ({ id }));
const under = (id: string, parent: string): NestingChange => ({ kind: "under", id, parent });

describe("the tree", () => {
  it("putting under, moving and taking out", () => {
    const items = after(alone("abcd"), under("b", "a"), under("c", "a"), under("d", "c"));
    expect(drawn(items)).toBe("a(b c(d))");
    expect(drawn(after(items, { kind: "by", id: "c", by: -1 }))).toBe("a(c(d) b)");
    expect(drawn(after(items, { kind: "by", id: "b", by: -1 }))).toBe("a(b c(d))");
    expect(drawn(after(items, { kind: "out", id: "d" }))).toBe("a(b c d)");
    expect(drawn(after(items, { kind: "out", id: "b" }))).toBe("a(c(d)) b");
    expect(drawn(after(items, under("d", "b")))).toBe("a(b(d) c)");
  });

  it("what is under one that goes takes its place", () => {
    const items = after(alone("abcdef"), under("b", "a"), under("c", "a"), under("f", "a"), under("d", "c"), under("e", "c"));
    expect(drawn(after(items, { kind: "gone", id: "c" }))).toBe("a(b d e f)");
    expect(drawn(after(items, { kind: "gone", id: "a" }))).toBe("b c(d e) f");
  });

  it("nothing goes under itself, or too deep", () => {
    const deep = after(alone("abcdefg"), under("b", "a"), under("c", "b"), under("d", "c"), under("e", "d"), under("g", "f"));
    expect(drawn(deep)).toBe("a(b(c(d(e)))) f(g)");
    expect(MAX_LEVELS).toBe(5);
    for (const parent of ["a", "c", "e"]) expect(() => after(deep, under("a", parent))).toThrow("under itself");
    expect(() => after(deep, under("f", "d"))).toThrow("5 levels");
    expect(drawn(after(deep, under("f", "c")))).toBe("a(b(c(d(e) f(g))))");
    expect(() => after(deep, under("a", "z"))).toThrow("no longer on your schedule");
  });

  it("reads anything that is stored, and loses nothing", () => {
    expect(drawn([{ id: "a", parent: "b" }, { id: "b", parent: "a" }])).toBe("a(b)");
    expect(drawn([{ id: "b", parent: "a" }, { id: "a", parent: "b" }])).toBe("a(b)");
    expect(drawn([{ id: "a", parent: "a" }, { id: "b", parent: "gone" }])).toBe("a b");
    expect(drawn([{ id: "x", parent: "b" }, { id: "a", parent: "c" }, { id: "b", parent: "a" }, { id: "c", parent: "b" }])).toBe("a(b(c x))");
    expect(drawn([{ id: "a" }, { id: "c", parent: "a" }, { id: "b", parent: "a" }, { id: "d", parent: "a", place: 3 }])).toBe("a(d b c)");
  });
});

describe("the rows", () => {
  const now = new Date(2026, 5, 10, 12);
  const at = (hour: number, day = 10) => new Date(2026, 5, day, hour).toISOString();
  const event = (id: string, parent?: string, content: Partial<DecryptedEvent> = {}, place = 0) =>
    ({ id, title: id, updatedAt: "", canEdit: true, privateDetails: { parent, place }, ...content }) as DecryptedEvent;
  const draw = (row: ListRow): string =>
    row.title + (row.under && !row.under.direct ? `^${row.under.title}` : "") + (row.children?.length ? `(${row.children.map(draw).join(" ")})` : "");
  const rows = (events: DecryptedEvent[]) => {
    const { tasks, goals } = nestRows(taskRows(events, localDay(now)), goalRows(events), events);
    return [tasks.map(draw).join(" "), goals.map(draw).join(" ")];
  };

  it("are inside those of what they are under, in their own order", () => {
    expect(rows([event("wake", undefined, { startTime: at(7) }), event("teeth", "wake", {}, 1), event("eat", "wake", { startTime: at(8) }, 0), event("lunch", undefined, { startTime: at(12) })]))
      .toEqual(["wake(eat teeth) lunch", ""]);
  });

  it("what is on today isn't put inside a goal", () => {
    expect(rows([event("spanish"), event("class", "spanish", { startTime: at(18) }), event("app", "spanish")]))
      .toEqual(["class^spanish", "spanish(app)"]);
  });

  it("are on their own, or one level up, when what they are under isn't on today", () => {
    const events = [event("day", undefined, { startTime: at(6) }), event("wake", "day", { startTime: at(7, 11) }), event("teeth", "wake"), event("late", undefined, { startTime: at(7, 12) }), event("bag", "late")];
    expect(rows(events)).toEqual(["day(teeth^wake)", "bag^late"]);
  });

  it("are with the first occurrence of something that is on more than once", () => {
    const [tasks] = rows([event("pills", undefined, { startTime: at(8), recurrence: { freq: "HOURLY", interval: 6 } as never }), event("water", "pills")]);
    expect(tasks).toBe("pills(water) pills pills");
  });
});

describe("in the keyring", () => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const key = generateSymmetricKey();
  let session: Session;
  let server: ReturnType<typeof keyringServer>;

  beforeEach(() => {
    clearKeyringCache();
    session = testSession();
    // Without an edit token: none of this needs one.
    const held = [1, 2, 3].map((n) => ({ eventId: id(n), viewToken: "v", eventKey: key, addedAt: "x", ...(n === 2 && { details: { later: 1 } }) }));
    server = keyringServer(session, { entries: held });
    for (const n of [1, 2, 3]) server.events.set(id(n), encryptEnvelope({ title: `${n}` }, key, "event"));
    vi.stubGlobal("fetch", vi.fn(server.fetch));
  });
  afterEach(() => vi.unstubAllGlobals());

  const stored = async () => drawn(placedOf((await listEvents(session)).events)).replace(/0{8}-0000-4000-8000-0{11}/g, "");

  it("two devices can't put items under each other", async () => {
    server.beforeWrite = () => {
      server.beforeWrite = () => {};
      server.elsewhere((contents) => ({
        ...contents,
        entries: contents.entries.map((e: any) => (e.eventId === id(1) ? { ...e, details: { parent: id(2), place: 0 } } : e)),
      }));
    };
    await expect(changeNesting(session, under(id(2), id(1)))).rejects.toThrow("under itself");
    expect(await stored()).toBe("2(1) 3");
  });

  it("leaving an item moves what is under it up, and keeps fields it doesn't know", async () => {
    await changeNesting(session, under(id(2), id(1)));
    await changeNesting(session, under(id(3), id(2)));
    expect(await stored()).toBe("1(2(3))");
    await leaveEvent(session, id(1));
    expect(await stored()).toBe("2(3)");
    expect(server.contents().entries[0].details).toEqual({ later: 1 });
    await expect(changeNesting(session, under(id(3), id(1)))).rejects.toThrow("no longer on your schedule");
  });
});
