import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { createEvent } from "../src/lib/events.js";
import { carryingFrom, changeNesting, clearKeyringCache } from "../src/lib/keyring.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

let session: Session;
let ids: Record<string, string>;
let server: ReturnType<typeof keyringServer>;
const Harness = () => <Schedule session={session} data={useEvents(session)} />;
async function show() {
  const view = render(<Harness />);
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  return view;
}
const put = (item: string, parent: string) => changeNesting(session, { kind: "under", id: ids[item]!, parent: ids[parent]! });

beforeEach(async () => {
  clearKeyringCache();
  session = testSession();
  saveSession(session);
  server = keyringServer(session);
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => server.fetch(url, init));
  ids = {};
  for (const title of ["Wake", "Teeth", "Eat"]) ids[title] = (await createEvent(session, { title })).id;
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const goals = () => within(screen.getByRole("list", { name: "Goals" }));
const under = (title: string) => {
  const list = screen.queryByRole("list", { name: `Under ${title}` });
  return list ? within(list).getAllByRole("listitem").map((item) => item.querySelector(".task-list-title")!.textContent) : null;
};
/** Shows what is under these. */
const unfold = (...titles: string[]) =>
  titles.forEach((title) => fireEvent.click(screen.getByRole("button", { name: new RegExp(`^\\d+ under ${title}$`), expanded: false })));
const arrange = (title: string) => {
  fireEvent.click(goals().getByRole("button", { name: `Arrange ${title}` }));
  return within(screen.getByRole("dialog", { name: `Arrange ${title}` }));
};

describe("nesting", () => {
  it("puts an item under another from the list, moves it there and takes it out", async () => {
    await show();
    let dialog = arrange("Teeth");
    fireEvent.click(dialog.getByRole("button", { name: "Put under" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Choose an item first.");
    fireEvent.change(dialog.getByLabelText("Put under"), { target: { value: ids.Wake } });
    fireEvent.click(dialog.getByRole("button", { name: "Put under" }));
    await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent("Now under Wake."));
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(under("Wake")).toEqual(["Teeth"]);
    const row = goals().getByRole("button", { name: /^Teeth ?, level 2, ?under Wake$/ });
    expect(row).toHaveFocus();

    await put("Eat", "Wake");
    dialog = arrange("Teeth");
    fireEvent.click(dialog.getByRole("button", { name: "Take out" }));
    await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent("Now on its own."));
    expect(under("Wake")).toEqual(["Eat"]);
  });

  it("says what is due soon in an item that is folded, and only then", async () => {
    await createEvent(session, { title: "Pay", deadline: "2020-01-14" }).then(({ id }) => (ids.Pay = id));
    await put("Pay", "Wake");
    await put("Teeth", "Wake");
    await show();
    const today = () => within(screen.getByRole("list", { name: /^Today/ }));
    const wake = () => today().getByRole("button", { name: /^Wake/ });
    expect(wake()).toHaveAccessibleName(/^Wake ?, ?Pay: Overdue: .*2020$/);
    expect(wake().querySelector(".overdue-mark")).toBeInTheDocument();
    unfold("Wake");
    expect(wake()).toHaveAccessibleName("Wake");
    expect(goals().getByRole("button", { name: /^Eat/ })).toBeInTheDocument();
  });

  it("checks off one occurrence under another, and undoing it unfolds the way to its row", async () => {
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    noon.setDate(noon.getDate() - 3);
    const daily = { startTime: noon.toISOString(), recurrence: { freq: "DAILY" as const, interval: 1 } };
    for (const title of ["Morning", "Stretch", "Shower"]) ids[title] = (await createEvent(session, { title, ...daily })).id;
    await put("Stretch", "Morning");
    await put("Shower", "Morning");
    await show();
    expect(under("Morning")).toBeNull();
    unfold("Morning");
    expect(under("Morning")).toEqual(["Stretch", "Shower"]);
    const list = within(screen.getByRole("region", { name: /^Today/ }));
    fireEvent.click(list.getByRole("checkbox", { name: "Done: Stretch" }));
    expect(under("Morning")).toEqual(["Shower"]);
    fireEvent.click(list.getByRole("button", { name: "1 under Morning" }));
    expect(under("Morning")).toBeNull();
    fireEvent.click(list.getByRole("button", { name: "Undo: Stretch" }));
    expect(under("Morning")).toEqual(["Stretch", "Shower"]);
    expect(document.activeElement).toHaveTextContent(/Stretch.*under Morning/);
  });

  it("offers what is left from an earlier day as a place for others, and not what is over", async () => {
    const at = (days: number, hour: number) => {
      const date = new Date();
      date.setDate(date.getDate() + days);
      date.setHours(hour, 0, 0, 0);
      return date.toISOString();
    };
    server.elsewhere((c) => ({ ...c, entries: [...c.entries, { itemKind: "carry", eventId: "carry", from: at(-5, 0) }] }));
    await createEvent(session, { title: "Call the bank", startTime: at(-1, 9) });
    await createEvent(session, { title: "Dinner", startTime: at(-1, 19), endTime: at(-1, 20) });
    await show();
    await screen.findByRole("button", { name: /^(?!(?:Arrange|Reschedule|Dismiss) ).*Call the bank/ });
    const options = within(arrange("Teeth").getByLabelText("Put under")).getAllByRole("option").map((o) => o.textContent);
    expect(options.some((o) => o!.includes("Call the bank"))).toBe(true);
    expect(options.some((o) => o!.includes("Dinner"))).toBe(false);
  });

  it("makes new goals under an item, one after another, with their place in one save", async () => {
    await put("Teeth", "Wake");
    // Saved the first time an account is opened, which would be counted.
    await carryingFrom(session, new Date());
    await show();
    const dialog = arrange("Wake");
    const field = dialog.getByLabelText("New goal under this");
    fireEvent.click(dialog.getByRole("button", { name: "Add under this" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Type a title first.");
    const saves = () => server.requests.filter((r) => r.url === "/api/keyring" && r.method === "PUT").length;
    const before = saves();
    fireEvent.change(field, { target: { value: " Stretch " } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent("“Stretch” added."));
    expect(saves()).toBe(before + 1);
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "Shower" } });
    fireEvent.click(dialog.getByRole("button", { name: "Add under this" }));
    await waitFor(() => expect(under("Wake")).toEqual(["Teeth", "Stretch", "Shower"]));
  });

  it("says so when a new goal is hidden, because what has no tag is", async () => {
    await show();
    const dialog = arrange("Wake");
    // From here on, "no tag" is hidden. The dialog stays open.
    fireEvent.click(screen.getByRole("checkbox", { name: "no tag", hidden: true }));
    const field = dialog.getByLabelText("New goal under this");
    fireEvent.change(field, { target: { value: "Stretch" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent("“Stretch” added, but hidden by its tags."));
  });

  it("keeps a new goal when the item it was for goes at that moment", async () => {
    await show();
    const dialog = arrange("Wake");
    server.beforeWrite = () => {
      server.beforeWrite = () => {};
      server.elsewhere((c) => ({ ...c, entries: c.entries.filter((e: { eventId: string }) => e.eventId !== ids.Wake) }));
    };
    fireEvent.change(dialog.getByLabelText("New goal under this"), { target: { value: "Stretch" } });
    fireEvent.click(dialog.getByRole("button", { name: "Add under this" }));
    expect(await goals().findByRole("button", { name: "Stretch" })).toBeInTheDocument();
    expect(goals().queryByRole("button", { name: "Wake" })).toBeNull();
  });

  it("offers no new goal under one at the last level", async () => {
    for (const title of ["Four", "Five"]) ids[title] = (await createEvent(session, { title })).id;
    const chain = ["Wake", "Teeth", "Eat", "Four", "Five"];
    for (let i = 1; i < chain.length; i++) await put(chain[i]!, chain[i - 1]!);
    await show();
    unfold("Wake", "Teeth", "Eat", "Four");
    const dialog = arrange("Five");
    expect(dialog.queryByLabelText("New goal under this")).toBeNull();
    expect(dialog.getByText(/at most 5 levels deep/)).toBeInTheDocument();
  });

  it("moves an item among those under the same one", async () => {
    await put("Teeth", "Wake");
    await put("Eat", "Wake");
    await show();
    unfold("Wake");
    expect(under("Wake")).toEqual(["Teeth", "Eat"]);
    const dialog = arrange("Eat");
    expect(dialog.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Teeth", "Eat"]);
    fireEvent.click(dialog.getByRole("button", { name: "Move up" }));
    await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent("Now 1 of 2."));
    expect(under("Wake")).toEqual(["Eat", "Teeth"]);
    fireEvent.click(dialog.getByRole("button", { name: "Move up" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Already the first.");
  });

  it("folds, remembers that here, and unfolds to put something in", async () => {
    await put("Teeth", "Wake");
    const view = await show();
    const toggle = () => goals().getByRole("button", { name: "1 under Wake" });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle());
    expect(under("Wake")).toEqual(["Teeth"]);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).toHaveFocus();
    view.unmount();
    let again = await show();
    expect(under("Wake")).toEqual(["Teeth"]);
    fireEvent.click(toggle());
    again.unmount();
    again = await show();
    expect(under("Wake")).toBeNull();
    const dialog = arrange("Eat");
    fireEvent.change(dialog.getByLabelText("Put under"), { target: { value: ids.Wake } });
    fireEvent.click(dialog.getByRole("button", { name: "Put under" }));
    await waitFor(() => expect(under("Wake")).toEqual(["Teeth", "Eat"]));
    // That wasn't asked for, so it isn't remembered.
    again.unmount();
    await show();
    expect(under("Wake")).toBeNull();
  });

  it("marks what comes next near the top, in words, in the place of the one before it", async () => {
    await put("Teeth", "Wake");
    await put("Eat", "Wake");
    for (const title of ["Aaa", "Bbb"]) await createEvent(session, { title, important: true });
    await show();
    const list = within(screen.getByRole("region", { name: /^Today/ }));
    const titles = () => list.getAllByRole("listitem").map((item) => item.querySelector(".task-list-title")!.textContent);
    const check = (title: string) => {
      const box = list.getByRole("checkbox", { name: `Done: ${title}` });
      box.focus();
      fireEvent.click(box);
    };
    const star = (title: string) => `Important: ★${title}`;
    expect(titles()).toEqual([star("Aaa"), star("Bbb"), "Wake"]);
    check("Wake");
    expect(titles()).toEqual(["Next: Teeth", star("Aaa"), star("Bbb"), "Eat"]);
    expect(list.getByRole("button", { name: /^Next ?: ?Teeth ?, ?under Wake$/ })).toBeInTheDocument();
    expect(list.getByText("“Wake” is done. Next: Teeth.")).toHaveAttribute("role", "status");
    check("Teeth");
    expect(titles()).toEqual(["Next: Eat", star("Aaa"), star("Bbb")]);
    expect(list.getByText("“Teeth” is done. Next: Eat.")).toBeInTheDocument();
    expect(list.getByRole("checkbox", { name: "Done: Eat" })).toHaveFocus();
    fireEvent.click(list.getByRole("button", { name: "Undo: Teeth" }));
    expect(list.getByRole("button", { name: /^Next ?: ?Teeth/ })).toHaveFocus();
    expect(titles().filter((title) => title!.startsWith("Next"))).toEqual(["Next: Teeth"]);
    // And the one they are under.
    fireEvent.click(list.getByRole("button", { name: /^▸|Done \(1\)/ }));
    fireEvent.click(list.getByRole("checkbox", { name: "Done: Wake" }));
    expect(list.queryByText("Next")).toBeNull();
    expect(list.getByRole("button", { name: "2 under Wake" })).toBeInTheDocument();
  });

  it("the arrow keys go through what is inside, in the order of the page", async () => {
    await put("Eat", "Wake");
    await show();
    const seen = [];
    unfold("Wake");
    fireEvent.focus(goals().getByRole("button", { name: "Wake" }));
    goals().getByRole("button", { name: "Wake" }).focus();
    for (let i = 0; i < 3; i++) {
      seen.push(document.activeElement!.querySelector(".task-list-title")!.textContent);
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    }
    expect(seen).toEqual(["Wake", "Eat", "Teeth"]);
  });

  it("is in the details too, and doesn't offer what can't be", async () => {
    await put("Teeth", "Wake");
    await show();
    unfold("Wake");
    fireEvent.click(goals().getByRole("button", { name: "Wake" }));
    let panel = within(screen.getByRole("dialog", { name: "Edit Wake" }));
    fireEvent.click(panel.getByRole("button", { name: /^Put under another item/ }));
    const options = within(panel.getByLabelText("Put under")).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["Choose an item", "Eat"]);
    fireEvent.click(panel.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(goals().getByRole("button", { name: /^Teeth/ }));
    panel = within(screen.getByRole("dialog", { name: "Edit Teeth" }));
    expect(panel.getByRole("button", { name: /^Under: Wake/ })).toBeInTheDocument();
  });

  it("deleting the one above keeps the items, and says so", async () => {
    await put("Teeth", "Wake");
    await put("Eat", "Wake");
    await show();
    fireEvent.click(goals().getByRole("button", { name: "Wake" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("“Wake” was removed. The 2 items under it are now on their own.")).toHaveAttribute("role", "status");
    expect(goals().getAllByRole("listitem")).toHaveLength(2);
    expect(under("Wake")).toBeNull();
  });
});
