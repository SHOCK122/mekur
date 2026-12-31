import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptEnvelope, encryptEnvelope } from "@schedule-app/crypto";
import type { EventContent } from "@schedule-app/shared";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { isDone } from "../src/lib/checkoffs.js";
import { createEvent, listEvents } from "../src/lib/events.js";
import { clearKeyringCache } from "../src/lib/keyring.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { applyChanges, emptyFile, fold, readFile, writeFile } from "../src/lib/stateFile.js";
import { addChange, knownCheckoffs, syncCheckoffs, waitingChanges } from "../src/lib/stateFileSync.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

let session: Session;
let server: ReturnType<typeof keyringServer>;
let online: boolean;

beforeEach(() => {
  // Noon, so that nothing here is near midnight.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 2, 10, 12) });
  localStorage.clear();
  clearKeyringCache();
  session = testSession();
  saveSession(session);
  server = keyringServer(session);
  online = true;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!online) throw new TypeError("Failed to fetch");
    return server.fetch(url, init);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const at = (hour: number, day = 10) => new Date(2027, 2, day, hour).toISOString();
const task = (title: string, hour: number, more: Partial<EventContent> = {}) => ({ title, startTime: at(hour), ...more });

function Harness() {
  return <Schedule session={session} data={useEvents(session)} />;
}
async function open(...contents: EventContent[]) {
  const ids: string[] = [];
  for (const [i, content] of contents.entries()) {
    ids.push((await createEvent(session, { rank: String.fromCharCode(97 + i), ...content })).id);
  }
  const view = render(<Harness />);
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  return { ids, ...view };
}
/** Someone else's event that this account can only view. */
const viewOnly = () =>
  server.elsewhere((contents) => ({
    ...contents,
    entries: contents.entries.map(({ editToken: _token, ...entry }: Record<string, unknown>) => entry),
  }));

const list = () => within(screen.getByRole("region", { name: /^Today/ }));
const box = (title: string) => list().getByRole("checkbox", { name: `Done: ${title}` });
const row = (title: string) => list().getByRole("button", { name: new RegExp(`^(?!Arrange ).*${title}$`) });
const note = () => list().getByRole("status");
const doneToggle = () => list().queryByRole("button", { name: /Done \(/ });
const doneList = () => within(list().getByRole("list", { name: "Done" }));
const titles = () => list().queryAllByRole("checkbox").map((b) => b.getAttribute("aria-label")!.slice(6));
const timelineName = (title: string) =>
  within(screen.getByRole("region", { name: "Timeline" })).getByRole("button", { name: new RegExp(title) });
const saved = async () => {
  const { file } = await syncCheckoffs(session);
  return (await listEvents(session)).events.filter((e) => isDone({ file, older: [] }, e)).map((e) => e.title);
};

describe("checking off in the list", () => {
  it("moves it to Done, says so, and hands focus to the next one", async () => {
    await open(task("Pills", 8), task("Dentist", 14), task("Swimming", 18));
    box("Dentist").focus();
    fireEvent.click(box("Dentist"));
    expect(titles()).toEqual(["Pills", "Swimming"]);
    expect(box("Swimming")).toHaveFocus();
    expect(note()).toHaveTextContent("“Dentist” is done.");
    expect(doneToggle()).toHaveTextContent("Done (1)");
    expect(doneToggle()).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    expect(await saved()).toEqual(["Dentist"]);
    // In place on the timeline, and not by colour alone.
    expect(timelineName("Dentist")).toHaveTextContent("Done: ✓Dentist");
  });

  it("can be undone right after, which puts focus back on it", async () => {
    await open(task("Pills", 8), { title: "Learn Spanish" });
    fireEvent.click(box("Learn Spanish"));
    fireEvent.click(list().getByRole("button", { name: "Undo: Learn Spanish" }));
    expect(row("Learn Spanish")).toHaveFocus();
    expect(note()).toHaveTextContent("“Learn Spanish” isn’t done any more.");
    expect(list().queryByRole("button", { name: /^Undo/ })).toBeNull();
    expect(doneToggle()).toBeNull();
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    expect(await saved()).toEqual([]);
  });

  it("the last one leaves focus on the list", async () => {
    await open(task("Pills", 8));
    box("Pills").focus();
    fireEvent.click(box("Pills"));
    expect(screen.getByRole("region", { name: /^Today/ })).toHaveFocus();
    expect(list().getByText("Nothing left today.")).toBeInTheDocument();
  });

  it("lists everything done, the latest first, and can be unchecked there", async () => {
    await open(task("Pills", 8), task("Dentist", 14), { title: "Learn Spanish" }, { title: "Old", startTime: at(9, 2) });
    addChange(session, knownCheckoffs(session), { item: (await listEvents(session)).events[3]!.id, state: "done" });
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: `schedule-app:waiting:${session.userId}:x` })));
    for (const title of ["Pills", "Dentist", "Learn Spanish"]) fireEvent.click(box(title));
    fireEvent.click(doneToggle()!);
    expect(titles()).toEqual(["Learn Spanish", "Dentist", "Pills", "Old"]);
    expect(doneList().getAllByRole("checkbox").every((b) => (b as HTMLInputElement).checked)).toBe(true);
    expect(doneList().getByRole("button", { name: /Old/ })).toHaveTextContent(/Mar 2|2 Mar/);
    box("Dentist").focus();
    fireEvent.click(box("Dentist"));
    expect(note()).toHaveTextContent("“Dentist” isn’t done any more.");
    // Focus stays there, on the one that took its place.
    expect(box("Pills")).toHaveFocus();
    expect(titles()).toEqual(["Dentist", "Learn Spanish", "Pills", "Old"]);
    expect(timelineName("Dentist")).not.toHaveTextContent("✓");
  });

  it("isn't offered for something that repeats", async () => {
    await open(task("Breakfast", 8, { recurrence: { freq: "DAILY", interval: 1 } }));
    expect(row("Breakfast")).toBeInTheDocument();
    expect(list().queryByRole("checkbox")).toBeNull();
  });

  it("someone who can only view it can't, and is told why", async () => {
    const { ids, unmount } = await open(task("Party", 18));
    unmount();
    viewOnly();
    clearKeyringCache();
    render(<Harness />);
    const checkbox = await waitFor(() => box("Party"));
    expect(checkbox).toHaveAttribute("aria-disabled", "true");
    expect(checkbox).toHaveAccessibleDescription(/Only people who can edit/);
    fireEvent.click(checkbox);
    expect(note()).toHaveTextContent("Only people who can edit this can check it off.");
    expect(checkbox).not.toBeChecked();
    expect(waitingChanges(session)).toEqual([]);
    expect(server.events.size).toBe(ids.length);
    fireEvent.click(row("Party"));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByRole("checkbox", { name: "Done" })).toBeNull();
    expect(dialog.getByText(/Only people who can edit this can check it off/)).toBeInTheDocument();
  });

  it("is kept when offline, and saved when the network is back", async () => {
    const { unmount } = await open(task("Pills", 8));
    online = false;
    fireEvent.click(box("Pills"));
    expect(note()).toHaveTextContent("“Pills” is done.");
    unmount();
    render(<Harness />);
    await waitFor(() => expect(doneToggle()).toBeInTheDocument());
    expect(waitingChanges(session)).toHaveLength(1);
    online = true;
    fireEvent(window, new Event("online"));
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    expect(await saved()).toEqual(["Pills"]);
  });

  it("changes nothing when the device has no room to remember it", async () => {
    await open(task("Pills", 8));
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    fireEvent.click(box("Pills"));
    full.mockRestore();
    expect(note()).toHaveTextContent(/no room to remember/);
    expect(box("Pills")).not.toBeChecked();
  });

  it("says when the check-offs come from a newer version", async () => {
    const { ids } = await open(task("Pills", 8), task("Dentist", 14));
    fireEvent.click(box("Pills"));
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    const { file } = server.contents<any>().entries.find((e: any) => e.itemKind === "checkoffs");
    expect(ids).not.toContain(file.eventId);
    server.events.set(file.eventId, encryptEnvelope({ v: 2, sections: [] }, file.eventKey, "event"));
    fireEvent.click(box("Dentist"));
    await waitFor(() => expect(note()).toHaveTextContent(/newer version/));
    expect(waitingChanges(session)).toHaveLength(1);
  });

  it("finds what was checked off so long ago that it moved to an older file", async () => {
    const { ids, unmount } = await open(task("Pills", 8), task("Dentist", 14));
    fireEvent.click(box("Dentist"));
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    unmount();
    const { file } = server.contents<any>().entries.find((e: any) => e.itemKind === "checkoffs");
    const older = emptyFile();
    const long = { person: "me", by: "me", occurrence: "", count: 0, device: "d", time: Date.now() - 90 * 86_400_000 };
    applyChanges(older, [{ id: "d.1", item: ids[0]!, state: "done", ...long }]);
    older.clock = Date.now();
    fold(older);
    const archive = { eventId: "00000000-0000-4000-b000-000000000001", viewToken: "v", editToken: "e", eventKey: file.eventKey };
    server.events.set(archive.eventId, encryptEnvelope(writeFile(older), file.eventKey, "event"));
    const main = readFile(decryptEnvelope(server.events.get(file.eventId)!, file.eventKey), Date.now());
    main.archives = [{ ...archive, years: [], lists: true }];
    main.revision += 1;
    server.events.set(file.eventId, encryptEnvelope(writeFile(main), file.eventKey, "event"));
    render(<Harness />);
    await waitFor(() => expect(doneToggle()).toHaveTextContent("Done (2)"));
    expect(titles()).toEqual([]);
  });

  it("makes no file for someone who never checks anything off", async () => {
    const { ids } = await open(task("Pills", 8));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect([...server.events.keys()]).toEqual(ids);
  });
});

describe("checking off in the details", () => {
  const dialog = () => within(screen.getByRole("dialog"));

  it("counts once saved, together with other changes", async () => {
    await open(task("Pills", 8), task("Dentist", 14));
    fireEvent.click(row("Pills"));
    expect(dialog().getByRole("checkbox", { name: "Done" })).not.toBeChecked();
    fireEvent.click(dialog().getByRole("checkbox", { name: "Done" }));
    expect(timelineName("Pills")).not.toHaveTextContent("✓");
    fireEvent.change(dialog().getByLabelText("Title"), { target: { value: "Vitamins" } });
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(timelineName("Vitamins")).toHaveTextContent("✓");
    await waitFor(() => expect(row("Dentist")).toHaveFocus());
    expect(note()).toHaveTextContent("is done.");
    expect(await saved()).toEqual(["Vitamins"]);
  });

  it("saving something else leaves alone what was checked off elsewhere meanwhile", async () => {
    const { ids } = await open(task("Pills", 8));
    const elsewhere = (state: "done" | "none") => {
      addChange(session, knownCheckoffs(session), { item: ids[0]!, state });
      act(() => void window.dispatchEvent(new StorageEvent("storage", { key: `schedule-app:waiting:${session.userId}:x` })));
    };
    fireEvent.click(row("Pills"));
    elsewhere("done");
    expect(dialog().getByRole("checkbox", { name: "Done" })).toBeChecked();
    fireEvent.change(dialog().getByLabelText("Title"), { target: { value: "Vitamins" } });
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await saved()).toEqual(["Vitamins"]);

    // What was chosen here counts, whatever happens elsewhere.
    fireEvent.click(timelineName("Vitamins"));
    await waitFor(() => screen.getByRole("dialog"));
    fireEvent.click(dialog().getByRole("checkbox", { name: "Done" }));
    elsewhere("none");
    elsewhere("done");
    expect(dialog().getByRole("checkbox", { name: "Done" })).not.toBeChecked();
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(box("Vitamins")).toBeInTheDocument());
  });

  it("unchecks too, and Cancel changes nothing", async () => {
    await open(task("Pills", 8));
    fireEvent.click(box("Pills"));
    fireEvent.click(timelineName("Pills"));
    await waitFor(() => screen.getByRole("dialog"));
    expect(dialog().getByRole("checkbox", { name: "Done" })).toBeChecked();
    fireEvent.click(dialog().getByRole("checkbox", { name: "Done" }));
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(timelineName("Pills")).toHaveTextContent("✓");
    fireEvent.click(timelineName("Pills"));
    await waitFor(() => screen.getByRole("dialog"));
    fireEvent.click(dialog().getByRole("checkbox", { name: "Done" }));
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(box("Pills")).toBeInTheDocument());
  });

  it("isn't there for something that repeats, or will", async () => {
    await open(task("Pills", 8));
    fireEvent.click(row("Pills"));
    fireEvent.click(dialog().getByRole("button", { name: /repeat/i }));
    expect(dialog().queryByRole("checkbox", { name: "Done" })).toBeNull();
  });
});
