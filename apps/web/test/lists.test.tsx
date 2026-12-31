import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptEnvelope, encryptEnvelope, generateSymmetricKey } from "@schedule-app/crypto";
import type { ListEntry } from "@schedule-app/shared";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { readEventContent, storedContent } from "../src/lib/eventContent.js";
import { changeEntries } from "../src/lib/events.js";
import { clearKeyringCache } from "../src/lib/keyring.js";
import {
  entriesAfter,
  MAX_ENTRIES,
  MAX_ENTRIES_BYTES,
  restoring,
  textProblem,
  typedIn,
  type EntryChange,
} from "../src/lib/lists.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

const entry = (id: string, text = id): ListEntry => ({ id, text });
const abc = [entry("a"), entry("b"), entry("c")];
const after = (entries: ListEntry[], ...changes: EntryChange[]) => {
  const result = entriesAfter(entries, changes);
  return [result.entries.map((e) => e.text).join(" "), ...result.problems];
};

describe("changes to a list", () => {
  it("add, edit, move, remove and put back", () => {
    expect(after(abc, { kind: "add", id: "d", text: "d" })).toEqual(["a b c d"]);
    expect(after(abc, { kind: "edit", id: "b", from: "b", to: "x" })).toEqual(["a x c"]);
    expect(after(abc, { kind: "move", id: "c", to: "before", other: "a" })).toEqual(["c a b"]);
    expect(after(abc, { kind: "move", id: "a", to: "after", other: "b" })).toEqual(["b a c"]);
    const gone = [abc[0]!, abc[1]!];
    expect(after(abc, { kind: "remove", entries: gone })).toEqual(["c"]);
    expect(after(abc, { kind: "remove", entries: gone }, restoring(abc, gone))).toEqual(["a b c"]);
  });

  it("give the same when they are made twice", () => {
    const changes: EntryChange[] = [
      { kind: "add", id: "d", text: "d" },
      { kind: "edit", id: "b", from: "b", to: "x" },
      { kind: "move", id: "c", to: "before", other: "a" },
      { kind: "remove", entries: [entry("a")] },
      restoring(abc, [abc[0]!]),
    ];
    for (const change of changes) expect(after(abc, change, change)).toEqual(after(abc, change));
  });

  it("say so when another device changed the same entry, and lose neither", () => {
    const there = [entry("a", "milk 2 l"), entry("b")];
    expect(after(there, { kind: "edit", id: "a", from: "milk", to: "oat milk" })).toEqual(["milk 2 l b", expect.stringMatching(/“milk” was changed to “milk 2 l”/)]);
    expect(after(there, { kind: "edit", id: "c", from: "tea", to: "coffee" })).toEqual(["milk 2 l b", expect.stringMatching(/“tea” was removed/)]);
    expect(after(there, { kind: "remove", entries: [entry("a", "milk")] })).toEqual(["milk 2 l b", expect.stringMatching(/wasn’t removed/)]);
    // One of many: it stays, and can be seen to.
    expect(after(there, { kind: "remove", entries: [entry("a", "milk"), entry("b")] })).toEqual(["milk 2 l"]);
    expect(after(there, { kind: "move", id: "a", to: "after", other: "gone" })).toEqual(["milk 2 l b"]);
  });

  it("stay within what an item can hold, and never stop making it smaller", () => {
    const full = Array.from({ length: MAX_ENTRIES }, (_, n) => entry(`${n}`));
    expect(entriesAfter(full, [{ kind: "add", id: "x", text: "x" }]).problems).toEqual([expect.stringMatching(/at most 500/)]);
    const wide = "漢".repeat(200);
    let entries: ListEntry[] = [];
    let problem: string | undefined;
    for (let n = 0; !problem; n++) ({ entries, problems: [problem] } = entriesAfter(entries, [{ kind: "add", id: `${n}`, text: wide }]));
    expect(problem).toMatch(/full/);
    expect(new TextEncoder().encode(JSON.stringify(entries)).length).toBeLessThanOrEqual(MAX_ENTRIES_BYTES);
    const content = { title: "漢".repeat(500), tags: Array.from({ length: 50 }, () => "😀".repeat(40)), entries };
    expect(encryptEnvelope(content, generateSymmetricKey(), "event").ciphertext.length).toBeLessThanOrEqual(128 * 1024);
    const over = [...entries, entry("y", wide), entry("z", wide)];
    expect(entriesAfter(over, [{ kind: "edit", id: "y", from: wide, to: "y" }]).problems).toEqual([]);
    expect(entriesAfter(over, [{ kind: "remove", entries: [over[0]!] }]).problems).toEqual([]);
  });

  it("say what was typed, as it was last", () => {
    expect(
      typedIn([
        { kind: "add", id: "a", text: "milk" },
        { kind: "add", id: "b", text: "tea" },
        { kind: "edit", id: "a", from: "milk", to: "oat milk" },
        { kind: "edit", id: "c", from: "x", to: "y" },
        { kind: "remove", entries: [entry("b", "tea")] },
        { kind: "move", id: "d", to: "before", other: "a" },
      ])
    ).toEqual(["oat milk", "y"]);
  });

  it("refuse an empty or long text", () => {
    expect(textProblem("  ")).toMatch(/type something/i);
    expect(textProblem("x".repeat(201))).toMatch(/at most 200.*has 201/);
    expect(textProblem(` ${"x".repeat(200)} `)).toBeNull();
  });
});

describe("a stored list", () => {
  it("is checked when read, and keeps what this version doesn't know", () => {
    const raw = { title: "x", entries: [{ id: "a", text: "a", due: 3 }, { id: "a", text: "twice" }, { id: 1, text: "b" }, null, { id: "c" }] };
    expect(readEventContent(raw)!.entries).toEqual([{ id: "a", text: "a", due: 3 }]);
    expect(storedContent(readEventContent(raw)!, { title: "y" })).toEqual({ ...raw, title: "y" });
    expect(readEventContent({ title: "x", entries: [] })!.entries).toEqual([]);
    expect(readEventContent({ title: "x", entries: "a" })!.entries).toBeUndefined();
  });
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const key = generateSymmetricKey();
let session: Session;
let server: ReturnType<typeof keyringServer>;
const stored = () => decryptEnvelope<{ title: string; entries: ListEntry[] }>(server.events.get(id(1))!, key);
const put = (content: object) => server.events.set(id(1), encryptEnvelope(content, key, "event"));
const texts = () => stored().entries.map((e) => e.text);

function start(entries: ListEntry[], access: { editToken?: string } = { editToken: "e" }) {
  clearKeyringCache();
  server = keyringServer(session, { entries: [{ eventId: id(1), viewToken: "v", ...access, eventKey: key, addedAt: "x" }] });
  put({ title: "Groceries", entries });
  vi.stubGlobal("fetch", vi.fn(server.fetch));
}
beforeEach(() => {
  localStorage.clear();
  session = testSession();
  saveSession(session);
});
afterEach(() => vi.unstubAllGlobals());

describe("two devices", () => {
  it("both keep what they did to different entries", async () => {
    start(abc);
    let first = true;
    server.beforeSave = async () => {
      if (first) put({ title: "Food", entries: [entry("a", "A"), entry("c"), entry("d")] });
      first = false;
    };
    expect(await changeEntries(session, id(1), [{ kind: "add", id: "e", text: "e" }, { kind: "edit", id: "c", from: "c", to: "C" }])).toMatchObject({ problems: [] });
    expect(stored()).toEqual({ title: "Food", entries: [entry("a", "A"), entry("c", "C"), entry("d"), entry("e")] });
  });

  it("save the rest when one change can't be made", async () => {
    start(abc);
    const { problems: refused } = await changeEntries(session, id(1), [
      { kind: "edit", id: "a", from: "old", to: "new" },
      { kind: "add", id: "d", text: "d" },
    ]);
    expect(refused).toHaveLength(1);
    expect(texts()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("lists on the page", () => {
  const Harness = () => <Schedule session={session} data={useEvents(session)} />;
  const open = async (name: RegExp) => {
    render(<Harness />);
    await userEvent.click(await within(await screen.findByRole("region", { name: "Lists" })).findByRole("button", { name }));
    return screen.findByRole("dialog", { name: "Groceries" });
  };
  const rows = (dialog: HTMLElement) => within(dialog).queryAllByRole("checkbox").map((box) => box.closest("label")!.textContent);

  it("aren't on today's list or among the goals", async () => {
    start(abc);
    render(<Harness />);
    await screen.findByRole("button", { name: "Groceries 3 left" });
    expect(within(screen.getByRole("region", { name: /^Today/ })).queryByText("Groceries")).toBeNull();
  });

  it("are made and filled without leaving the field", async () => {
    clearKeyringCache();
    server = keyringServer(session, { entries: [] });
    vi.stubGlobal("fetch", vi.fn(server.fetch));
    render(<Harness />);
    await userEvent.type(await screen.findByLabelText("Name of the new list"), " Groceries {Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Groceries" });
    const field = within(dialog).getByLabelText("New entry", { selector: "input" });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.type(field, "milk{Enter}eggs{Enter}bread{Enter}");
    expect(field).toHaveFocus();
    expect(rows(dialog)).toEqual(["milk", "eggs", "bread"]);
    await waitFor(() => {
      const [envelope] = [...server.events.values()];
      const { entries } = server.contents();
      const held = entries.find((e) => e.itemKind === undefined)!;
      expect(decryptEnvelope<{ entries: ListEntry[] }>(envelope!, held.eventKey as string).entries.map((e) => e.text)).toEqual(["milk", "eggs", "bread"]);
    });
    expect(JSON.stringify(server.requests)).not.toMatch(/milk|Groceries/);
  });

  it("tick, clear and undo, with the ticks kept out of the item", async () => {
    start(abc);
    const dialog = await open(/3 left/);
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "a" }));
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "c" }));
    expect(stored().entries).toEqual(abc);
    await userEvent.click(within(dialog).getByRole("button", { name: "Clear ticked (2)" }));
    expect(rows(dialog)).toEqual(["b"]);
    expect(within(dialog).getByRole("status")).toHaveTextContent("2 entries cleared.");
    await waitFor(() => expect(texts()).toEqual(["b"]));
    await userEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    expect(rows(dialog)).toEqual(["a", "b", "c"]);
    expect(within(dialog).getAllByRole("checkbox").map((box) => (box as HTMLInputElement).checked)).toEqual([true, false, true]);
    await waitFor(() => expect(texts()).toEqual(["a", "b", "c"]));
    expect(within(dialog).getByRole("button", { name: "Edit a" })).toHaveFocus();
  });

  it("edit, move and remove an entry, and keep the focus", async () => {
    start(abc);
    const dialog = await open(/3 left/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Edit b" }));
    const text = within(dialog).getByLabelText("Text");
    expect(text).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Move up" }));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Now 1 of 3.");
    expect(within(dialog).getByRole("button", { name: "Move up" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Move up" }));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Already the first.");
    await userEvent.clear(within(dialog).getByLabelText("Text"));
    await userEvent.type(within(dialog).getByLabelText("Text"), "B{Enter}");
    expect(within(dialog).getByRole("button", { name: "Edit B" })).toHaveFocus();
    await waitFor(() => expect(texts()).toEqual(["B", "a", "c"]));
    await userEvent.click(within(dialog).getByRole("button", { name: "Edit B" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(within(dialog).getByRole("button", { name: "Edit a" })).toHaveFocus();
    await waitFor(() => expect(texts()).toEqual(["a", "c"]));
  });

  it("keep what couldn't be saved on screen, and save it later", async () => {
    start(abc);
    const dialog = await open(/3 left/);
    const working = server.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT" && url.includes("/events/")) throw new TypeError("Failed to fetch");
      return working(url, init);
    }));
    await userEvent.type(within(dialog).getByLabelText("New entry", { selector: "input" }), "d{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/aren’t saved yet/);
    expect(rows(dialog)).toEqual(["a", "b", "c", "d"]);
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    vi.stubGlobal("fetch", vi.fn(working));
    await userEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(texts()).toEqual(["a", "b", "c", "d"]));
    await waitFor(() => expect(within(dialog).queryByRole("alert")).toBeNull());
  });

  it("name what was typed into a list that was deleted meanwhile, and show later errors", async () => {
    start(abc);
    const dialog = await open(/3 left/);
    const remove = () => {
      server.events.delete(id(1));
      server.elsewhere((c) => ({ ...c, entries: [] }));
    };
    remove();
    await userEvent.type(within(dialog).getByLabelText("New entry", { selector: "input" }), "oat milk{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("“Groceries”: This list was deleted");
    expect(within(alert).getByRole("listitem")).toHaveTextContent("oat milk");

    // Another error is shown too: nothing counts as open any more.
    const working = server.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url === "/api/events") throw new TypeError("Failed to fetch");
      return working(url, init);
    }));
    const lists = screen.getByRole("region", { name: "Lists" });
    await userEvent.type(within(lists).getByLabelText("Name of the new list"), "Films{Enter}");
    expect(await screen.findByText(/Failed to fetch|connection|reach/i)).toBeInTheDocument();

    await userEvent.click(within(lists).getByRole("button", { name: "Close this message" }));
    expect(within(lists).queryByText("oat milk")).toBeNull();
    expect(within(lists).getByLabelText("Name of the new list")).toHaveFocus();
  });

  it("offer to try again or discard when the list goes while something waits", async () => {
    start(abc);
    const dialog = await open(/3 left/);
    const working = server.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT" && url.includes("/events/")) throw new TypeError("Failed to fetch");
      return working(url, init);
    }));
    await userEvent.type(within(dialog).getByLabelText("New entry", { selector: "input" }), "tea{Enter}");
    await within(dialog).findByRole("alert");
    server.events.delete(id(1));
    server.elsewhere((c) => ({ ...c, entries: [] }));
    vi.stubGlobal("fetch", vi.fn(working));
    // Another change on the page reads everything again.
    const name = within(screen.getByRole("region", { name: "Lists", hidden: true })).getByLabelText("Name of the new list");
    fireEvent.change(name, { target: { value: "Films" } });
    fireEvent.submit(name.closest("form")!);
    await screen.findByRole("dialog", { name: "Films" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const lists = screen.getByRole("region", { name: "Lists" });
    expect(within(lists).getByText("tea")).toBeInTheDocument();
    expect(within(lists).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    fireEvent.click(within(lists).getByRole("button", { name: "Discard" }));
    expect(within(lists).queryByText("tea")).toBeNull();
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
  });

  it("keep showing what is saved when it can't be read back", async () => {
    start(abc);
    const dialog = await open(/3 left/);
    const working = server.fetch;
    let saved = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (saved) throw new TypeError("Failed to fetch");
      const answer = await working(url, init);
      if (init?.method === "PUT" && url.includes("/events/")) saved = true;
      return answer;
    }));
    await userEvent.type(within(dialog).getByLabelText("New entry", { selector: "input" }), "d{Enter}");
    expect(await screen.findByText(/offline/i)).toBeInTheDocument();
    expect(texts()).toEqual(["a", "b", "c", "d"]);
    expect(rows(dialog)).toEqual(["a", "b", "c", "d"]);
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
  });

  it("say what another device changed", async () => {
    start(abc);
    const dialog = await open(/3 left/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Edit a" }));
    put({ title: "Groceries", entries: [entry("a", "apples"), entry("b")] });
    fireEvent.change(within(dialog).getByLabelText("Text"), { target: { value: "avocado" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("“a” was changed to “apples” on another device");
    expect(rows(dialog)).toEqual(["apples", "b"]);
  });

  it("can only be read by someone with view access", async () => {
    start(abc, {});
    const dialog = await open(/3 entries/);
    expect(within(dialog).queryAllByRole("checkbox")).toEqual([]);
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["Remove from my lists", "Close"]);
    expect(within(dialog).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["a", "b", "c"]);
  });

  it("are renamed, and deleted only after a question", async () => {
    start(abc);
    let dialog = await open(/3 left/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await userEvent.clear(within(dialog).getByLabelText("Name of the list"));
    await userEvent.type(within(dialog).getByLabelText("Name of the list"), "Food{Enter}");
    dialog = await screen.findByRole("dialog", { name: "Food" });
    expect(stored()).toEqual({ title: "Food", entries: abc });
    await userEvent.click(await within(dialog).findByRole("button", { name: "Delete" }));
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete list" }));
    await waitFor(() => expect(server.events.has(id(1))).toBe(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => {});
    expect(screen.getByLabelText("Name of the new list")).toHaveFocus();
  });
});
