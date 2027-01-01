import { describe, expect, it } from "vitest";
import { howNear, nearText } from "../src/lib/deadline.js";
import type { DecryptedEvent } from "../src/lib/events.js";
import { nestRows } from "../src/lib/nesting.js";
import { localDay, todaysList, type ListRow } from "../src/lib/taskList.js";
import { arranged, inOrderOf, type Arranged } from "../src/lib/taskOrder.js";

// Local times. Wednesday 10 March 2027, noon.
const NOW = new Date("2027-03-10T12:00");
const FROM = new Date("2027-01-01T00:00");
const at = (text: string) => new Date(text).toISOString();
const item = (title: string, more: Partial<DecryptedEvent> = {}): DecryptedEvent => ({ id: title, title, canEdit: true, ...more });
const today = (hour: number) => at(`2027-03-10T${String(hour).padStart(2, "0")}:00`);
const daily = { freq: "DAILY", interval: 1, tzid: Intl.DateTimeFormat().resolvedOptions().timeZone } as const;

function listOf(events: DecryptedEvent[], { now = NOW, from = FROM as Date | null } = {}) {
  const list = todaysList(events, localDay(now), now, from, () => false);
  return { ...list, ...arranged(nestRows(list.tasks, list.goals, events)) };
}
const names = (rows: ListRow[]): string[] => rows.map(({ title, children = [] }) => title + (children.length ? `(${names(children).join(" ")})` : ""));
const order = (events: DecryptedEvent[], options?: Parameters<typeof listOf>[1]) => {
  const { tasks, goals } = listOf(events, options);
  return [names(tasks).join(" "), names(goals).join(" ")];
};

describe("how near a deadline is", () => {
  const near = (deadline: string, now = NOW) => howNear(deadline, localDay(now).start, now);
  it("goes by days, and by the minute for one with a time", () => {
    expect(["2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12", "2027-03-16", "2027-03-17"].map((d) => near(d))).toEqual(
      ["overdue", "today", "tomorrow", "week", "week", "later"]
    );
    expect(near(at("2027-03-10T12:00"))).toBe("overdue");
    expect(near(at("2027-03-10T12:01"))).toBe("today");
    expect(near(at("2027-03-11T00:01"))).toBe("tomorrow");
    // One without a time has the whole day.
    expect(near("2027-03-10", new Date("2027-03-10T23:59:59"))).toBe("today");
    expect(near("2027-03-10", new Date("2027-03-11T00:00"))).toBe("overdue");
  });

  it("isn't a day off when the clocks change", () => {
    for (let day = 1; day < 365; day++) {
      const now = new Date(2027, 0, day, 23, 30);
      const date = (n: number) => {
        const d = new Date(2027, 0, day + n);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      expect([-1, 0, 1, 2, 6, 7].map((n) => near(date(n), now))).toEqual(["overdue", "today", "tomorrow", "week", "week", "later"]);
    }
  });

  it("is said in words", () => {
    expect(nearText("2027-03-10", "today", "en-GB")).toBe("by today");
    expect(nearText(at("2027-03-11T17:05"), "tomorrow", "en-GB")).toBe("by tomorrow, 17:05");
    expect(nearText("2027-03-09", "overdue", "en-GB")).toMatch(/^Overdue: Tue,? 9 Mar/);
    expect(nearText("2027-03-12", "week", "en-GB")).toMatch(/^by Fri,? 12 Mar/);
  });
});

describe("the order of the list", () => {
  it("is overdue, then how near, important, missed and the time", () => {
    const events = [
      item("noon", { startTime: today(12) }),
      item("early", { startTime: today(6) }),
      item("missed twice", { startTime: at("2027-03-09T20:00"), recurrence: daily }),
      item("missed often", { startTime: at("2027-03-03T21:00"), recurrence: daily }),
      item("important", { startTime: today(22), important: true }),
      item("due in two days", { startTime: today(23), deadline: "2027-03-12" }),
      item("due tomorrow", { startTime: today(23), deadline: "2027-03-11" }),
      item("due today", { startTime: today(23), deadline: "2027-03-10" }),
      item("overdue", { startTime: today(23), deadline: "2027-03-09" }),
    ];
    const expected = "overdue, due today, due tomorrow, due in two days, important, missed often, missed twice, early, noon";
    const titles = (all: DecryptedEvent[]) => listOf(all).tasks.map((row) => row.title).join(", ");
    expect(titles(events)).toBe(expected);
    expect(titles([...events].reverse())).toBe(expected);
  });

  it("has the important one first among those that are as near, and the latest overdue one before old ones", () => {
    expect(
      order([
        item("old", { deadline: "2026-11-01" }),
        item("recent", { deadline: "2027-03-08" }),
        item("old!", { deadline: "2026-10-01", important: true }),
        item("five", { deadline: at("2027-03-10T17:00") }),
        item("day", { deadline: "2027-03-10" }),
      ])
    ).toEqual(["old! recent old five day", ""]);
  });

  it("has goals with today's from the day before, and the rest in order", () => {
    expect(
      order([
        item("none", { rank: "a" }),
        item("none2", { rank: "b" }),
        item("star", { rank: "c", important: true }),
        item("april", { deadline: "2027-04-20" }),
        item("march", { deadline: "2027-03-25" }),
        item("friday", { deadline: "2027-03-12" }),
        item("tomorrow", { deadline: "2027-03-11" }),
        item("lunch", { startTime: today(12) }),
      ])
    ).toEqual(["tomorrow lunch", "friday star march april none none2"]);
  });

  it("keeps what is under an item in its own order, and goes by the nearest in it", () => {
    const under = (title: string, place: number, more: object = {}) => item(title, { privateDetails: { parent: "paper", place }, ...more });
    const events = [
      item("lunch", { startTime: today(12) }),
      item("paper"),
      under("outline", 0),
      under("print", 1, { deadline: "2027-03-09" }),
      item("spanish"),
    ];
    expect(order(events)).toEqual(["paper(outline print) lunch", "spanish"]);
  });

  it("leaves what can't be checked off in its place once it is overdue", () => {
    const shared = (deadline: string) => item("shared", { canEdit: false, deadline });
    const lunch = item("lunch", { startTime: today(12) });
    expect(order([lunch, shared("2027-03-10")])).toEqual(["shared lunch", ""]);
    expect(order([lunch, shared("2027-03-09")])).toEqual(["lunch", "shared"]);
    expect(listOf([shared("2027-03-09")]).goals[0]!.near).toBe("overdue");
  });

  it("has what is due soon whatever day it is on, and only once", () => {
    const talk = (more: object) => item("talk", { startTime: at("2027-03-08T09:00"), endTime: at("2027-03-08T10:00"), ...more });
    expect(listOf([talk({})])).toMatchObject({ tasks: [], past: [{ title: "talk" }] });
    expect(listOf([talk({ deadline: "2027-03-11" })])).toMatchObject({ tasks: [{ title: "talk", carried: true }], past: [] });
    expect(listOf([talk({ deadline: "2027-03-12" })])).toMatchObject({ tasks: [], past: [{ title: "talk" }] });
    // Also while it isn't known since when things are carried along.
    expect(order([item("next", { startTime: at("2027-03-15T09:00"), deadline: "2027-03-10" })], { from: null })).toEqual(["next", ""]);
  });

  it("doesn't go by a deadline on something that repeats", () => {
    const [row] = listOf([item("bins", { startTime: today(23), recurrence: daily, deadline: "2027-03-01" })]).tasks;
    expect(row!.near).toBeUndefined();
  });
});

describe("the order while the list is used", () => {
  const lists = (tasks: string, goals = "") => {
    const rows = (text: string, kind: string) => text.split(" ").filter(Boolean).map((key) => ({ key, kind }));
    return { tasks: rows(tasks, "task"), goals: rows(goals, "goal") } as unknown as Arranged;
  };
  const after = (before: Arranged, next: Arranged) => {
    const { tasks, goals } = inOrderOf(before, next);
    return [tasks.map((r) => r.key).join(" "), goals.map((r) => r.key).join(" ")];
  };
  it("stays, without what is gone, and with what is new after the one before it", () => {
    expect(after(lists("a b c", "x y"), lists("c b n a", "y m x"))).toEqual(["a b n c", "x y m"]);
    expect(after(lists("a b c"), lists("new c a"))).toEqual(["new a c", ""]);
    expect(after(lists("a", "x"), lists("", ""))).toEqual(["", ""]);
  });
  it("leaves a goal where it is when it rises, or no longer does", () => {
    const risen = lists("x a", "y");
    Object.assign(risen.tasks[0]!, { kind: "goal" });
    expect(after(lists("a", "x y"), risen)).toEqual(["a", "x y"]);
    expect(after(risen, lists("a", "x y"))).toEqual(["x a", "y"]);
    // One that gets a time can't stay with the goals.
    expect(after(lists("a", "x y"), lists("x a", "y"))).toEqual(["x a", "y"]);
  });
});
