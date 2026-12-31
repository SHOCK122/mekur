import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { createEvent } from "../src/lib/events.js";
import { changeNesting, clearKeyringCache } from "../src/lib/keyring.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

let session: Session;
let ids: Record<string, string>;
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
  const server = keyringServer(session);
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

  it("moves an item among those under the same one", async () => {
    await put("Teeth", "Wake");
    await put("Eat", "Wake");
    await show();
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
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle());
    expect(under("Wake")).toBeNull();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveFocus();
    view.unmount();
    await show();
    expect(under("Wake")).toBeNull();
    const dialog = arrange("Eat");
    fireEvent.change(dialog.getByLabelText("Put under"), { target: { value: ids.Wake } });
    fireEvent.click(dialog.getByRole("button", { name: "Put under" }));
    await waitFor(() => expect(under("Wake")).toEqual(["Teeth", "Eat"]));
  });

  it("the arrow keys go through what is inside, in the order of the page", async () => {
    await put("Eat", "Wake");
    await show();
    const seen = [];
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
