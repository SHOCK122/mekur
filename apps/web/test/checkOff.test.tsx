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
const row = (title: string) => list().getByRole("button", { name: new RegExp(`^(?!(?:Arrange|Reschedule|Dismiss) ).*${title}$`) });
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
    server.events.set(file.eventId, encryptEnvelope({ v: 3 }, file.eventKey, "event"));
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

  it("isn't there for something that will repeat", async () => {
    await open(task("Pills", 8));
    fireEvent.click(row("Pills"));
    fireEvent.click(dialog().getByRole("button", { name: /repeat/i }));
    expect(dialog().queryByRole("checkbox", { name: "Done" })).toBeNull();
  });
});

describe("checking off something that repeats", () => {
  const daily: EventContent["recurrence"] = { freq: "DAILY", interval: 1, tzid: Intl.DateTimeFormat().resolvedOptions().timeZone };
  const breakfast = (more: Partial<EventContent> = {}) => ({ title: "Breakfast", startTime: at(8, 7), recurrence: daily, ...more });
  const dialog = () => within(screen.getByRole("dialog"));
  const save = async () => {
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };
  const nextDay = () => act(async () => {
    vi.setSystemTime(new Date(2027, 2, 11, 12));
    await new Promise((resolve) => setTimeout(resolve, 1100));
  });

  it("counts for today only", async () => {
    await open(breakfast(), task("Dentist", 14));
    fireEvent.click(box("Breakfast"));
    expect(titles()).toEqual(["Dentist"]);
    expect(note()).toHaveTextContent("“Breakfast” is done.");
    fireEvent.click(doneToggle()!);
    expect(doneList().getByRole("button", { name: /Breakfast/ })).toHaveTextContent(/8:00/);
    await nextDay();
    // Yesterday's Dentist wasn't done.
    expect(titles()).toEqual(["Dentist", "Breakfast"]);
    expect(box("Breakfast")).not.toBeChecked();
    expect(doneToggle()).toBeNull();
  });

  it("can be undone, and unchecked in Done", async () => {
    await open(breakfast(), task("Dentist", 14));
    fireEvent.click(box("Breakfast"));
    fireEvent.click(list().getByRole("button", { name: "Undo: Breakfast" }));
    expect(row("Breakfast")).toHaveFocus();
    fireEvent.click(box("Breakfast"));
    fireEvent.click(doneToggle()!);
    fireEvent.click(doneList().getByRole("checkbox"));
    expect(titles()).toEqual(["Breakfast", "Dentist"]);
    // Undoing that goes to where it is now.
    fireEvent.click(list().getByRole("button", { name: "Undo: Breakfast" }));
    expect(doneList().getByRole("checkbox")).toBeChecked();
    expect(doneList().getByRole("button", { name: /Breakfast/ })).toHaveFocus();
  });

  it("each time of the day on its own, and says which", async () => {
    await open(breakfast({ title: "Teeth", recurrence: { ...daily!, extraTimes: ["21:15"] } }), task("Dentist", 14));
    const both = list().getAllByRole("checkbox", { name: /^Done: Teeth, / });
    expect(both.map((b) => b.getAttribute("aria-label"))).toEqual([expect.stringMatching(/8:00/), expect.stringMatching(/9:15/)]);
    both[0]!.focus();
    fireEvent.click(both[0]!);
    expect(titles()).toEqual(["Dentist", expect.stringMatching(/^Teeth, 9:15/)]);
    // The next one down, not the evening's.
    expect(box("Dentist")).toHaveFocus();
  });

  it("stays checked when the series is moved, to another day or time", async () => {
    await open(breakfast());
    fireEvent.click(box("Breakfast"));
    fireEvent.click(doneToggle()!);
    fireEvent.click(doneList().getByRole("button", { name: /Breakfast/ }));
    // Another time of day keeps it.
    fireEvent.change(dialog().getByLabelText("Starts"), { target: { value: "2027-03-07T10:00" } });
    await save();
    await waitFor(() => expect(doneList().getByRole("button", { name: /Breakfast/ })).toHaveTextContent(/10:00/));
    fireEvent.click(doneList().getByRole("button", { name: /Breakfast/ }));
    // A day later, it is tomorrow's.
    fireEvent.change(dialog().getByLabelText("Starts"), { target: { value: "2027-03-08T10:00" } });
    await save();
    await waitFor(() => expect(box("Breakfast")).not.toBeChecked());
    await nextDay();
    await waitFor(() => expect(doneToggle()).toBeInTheDocument());
  });

  it("in the details, of the one that was opened, also together with moving only that one", async () => {
    await open(breakfast());
    fireEvent.click(row("Breakfast"));
    expect(dialog().getByRole("checkbox", { name: /^Done on .*Mar 10|^Done on .*10 Mar/ })).not.toBeChecked();
    fireEvent.click(dialog().getByRole("radio", { name: /only this one/i }));
    fireEvent.change(dialog().getByLabelText("Starts"), { target: { value: "2027-03-10T09:30" } });
    fireEvent.click(dialog().getByRole("checkbox", { name: /^Done on/ }));
    await save();
    fireEvent.click(doneToggle()!);
    expect(doneList().getByRole("button", { name: /Breakfast/ })).toHaveTextContent(/9:30/);
    fireEvent.click(doneList().getByRole("button", { name: /Breakfast/ }));
    expect(dialog().getByRole("checkbox", { name: /^Done on/ })).toBeChecked();
  });

  it("stays checked today when the repeat is changed", async () => {
    await open(breakfast());
    fireEvent.click(box("Breakfast"));
    fireEvent.click(doneToggle()!);
    fireEvent.click(doneList().getByRole("button", { name: /Breakfast/ }));
    fireEvent.change(dialog().getByLabelText(/^Every$|interval/i), { target: { value: "3" } });
    await save();
    // Every three days from the 7th: today still.
    expect(doneList().getByRole("checkbox")).toBeChecked();
    const [event] = (await listEvents(session)).events;
    expect(event!.history).toMatchObject([{ id: 0 }, { id: 1, since: new Date().toISOString() }]);
  });

  it("marks the occurrences on the timeline that are done", async () => {
    await open(breakfast());
    fireEvent.click(box("Breakfast"));
    expect(timelineName("Breakfast")).toHaveTextContent("Done: ✓Breakfast");
  });

  it("someone who can only view it is told why not", async () => {
    const { unmount } = await open(breakfast());
    unmount();
    viewOnly();
    clearKeyringCache();
    render(<Harness />);
    const checkbox = await waitFor(() => box("Breakfast"));
    fireEvent.click(checkbox);
    expect(note()).toHaveTextContent("Only people who can edit this can check it off.");
    expect(waitingChanges(session)).toEqual([]);
  });

  it("reads an older file once something from then is on screen", async () => {
    const { unmount } = await open(breakfast({ startTime: at(8, 1) }));
    fireEvent.click(box("Breakfast"));
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    unmount();
    const { file } = server.contents<any>().entries.find((e: any) => e.itemKind === "checkoffs");
    const main = readFile(decryptEnvelope(server.events.get(file.eventId)!, file.eventKey), Date.now());
    // All of it moves to an older file.
    main.clock += 40 * 86_400_000;
    fold(main);
    const older = { ...main, raw: {} };
    const archive = { eventId: "00000000-0000-4000-b000-000000000002", viewToken: "v", editToken: "e", eventKey: file.eventKey };
    server.events.set(archive.eventId, encryptEnvelope(writeFile(older), file.eventKey, "event"));
    const next = { ...emptyFile(), revision: main.revision + 1, clock: Date.now(), archives: [{ ...archive, years: [2027], lists: false }] };
    server.events.set(file.eventId, encryptEnvelope(writeFile(next), file.eventKey, "event"));
    for (const key of Object.keys(localStorage)) if (/checkoff/i.test(key)) localStorage.removeItem(key);
    render(<Harness />);
    await waitFor(() => expect(doneToggle()).toHaveTextContent("Done (1)"));
  });
});

describe("what wasn't done on earlier days", () => {
  const daily: EventContent["recurrence"] = { freq: "DAILY", interval: 1, tzid: Intl.DateTimeFormat().resolvedOptions().timeZone };
  /** Since when it is carried along, as another device set it. */
  const since = (day: number) =>
    server.elsewhere((contents) => ({ ...contents, entries: [...contents.entries, { itemKind: "carry", eventId: "carry", from: at(0, day) }] }));

  it("stays on the list, with a count in signs and in words", async () => {
    since(1);
    await open(task("Dentist", 14), { title: "Post", startTime: at(9, 8) }, { title: "Breakfast", startTime: at(8, 8), recurrence: daily });
    expect(await waitFor(() => row("Post"))).toHaveAccessibleName(/(Mar 8|8 Mar) ?, ?Post$/);
    const breakfast = list().getByRole("button", { name: /^(?!(?:Arrange|Reschedule|Dismiss) ).*Breakfast/ });
    expect(breakfast).toHaveAccessibleName(/Breakfast\s*, 3 not done$/);
    expect(breakfast).toHaveTextContent("Breakfast ×3");
    // What was missed most is first.
    expect(titles()).toEqual(["Breakfast", "Post", "Dentist"]);
    fireEvent.click(box("Breakfast"));
    expect(titles()).toEqual(["Post", "Dentist"]);
    fireEvent.click(list().getByRole("button", { name: "Undo: Breakfast" }));
    expect(list().getByRole("button", { name: /3 not done$/ })).toHaveFocus();
    fireEvent.click(box("Post"));
    fireEvent.click(list().getByRole("button", { name: "Undo: Post" }));
    expect(row("Post")).toHaveFocus();
  });

  it("the last one of a repeat can be checked off and undone too", async () => {
    since(1);
    await open({ title: "Bins", startTime: at(9, 1), recurrence: { ...daily, freq: "WEEKLY" } }, task("Dentist", 14));
    fireEvent.click(await waitFor(() => box("Bins")));
    expect(titles()).toEqual(["Dentist"]);
    fireEvent.click(list().getByRole("button", { name: "Undo: Bins" }));
    expect(list().getByRole("button", { name: /Bins\s*, 2 not done$/ })).toHaveFocus();
  });

  describe("past events", () => {
    const weekly = { ...daily, freq: "WEEKLY" } as const;
    const meeting = { title: "Team meeting", startTime: at(9, 1), endTime: at(10, 1), recurrence: weekly };
    const party = { title: "Party", startTime: at(19, 8), endTime: at(22, 8) };
    const toggle = () => list().queryByRole("button", { name: /Did these happen\?/ });
    const names = () =>
      within(list().getByRole("list", { name: "Did these happen?" })).getAllByRole("listitem").map((li) => li.querySelector(".task-list-title")!.textContent);
    const opened = async (...contents: EventContent[]) => {
      since(1);
      const view = await open(...contents);
      fireEvent.click(await list().findByRole("button", { name: /Did these happen/ }));
      return view;
    };

    it("wait in a group that is folded, and isn't there when it is empty", async () => {
      since(1);
      await open(meeting, party);
      expect(await list().findByRole("button", { name: /Did these happen/ })).toHaveTextContent("Did these happen? (2)");
      expect(toggle()).toHaveAttribute("aria-expanded", "false");
      expect(titles()).toEqual([]);
      fireEvent.click(toggle()!);
      expect(names()).toEqual(["Party", "Team meeting ×2, 2 not done"]);

      box("Team meeting").focus();
      fireEvent.click(box("Team meeting"));
      expect(toggle()).toHaveTextContent("(1)");
      expect(note()).toHaveTextContent("“Team meeting” is done.");
      expect(box("Party")).toHaveFocus();
      fireEvent.click(box("Party"));
      expect(toggle()).toBeNull();
      fireEvent.click(list().getByRole("button", { name: "Undo: Party" }));
      expect(row("Party")).toHaveFocus();
    });

    it("can be dismissed, which can be undone, and isn't the same as done", async () => {
      await opened(party);
      fireEvent.click(list().getByRole("button", { name: "Dismiss Party" }));
      expect(toggle()).toBeNull();
      expect(doneToggle()).toBeNull();
      expect(note()).toHaveTextContent("“Party” is dismissed. It isn’t marked done.");
      await waitFor(() => expect(waitingChanges(session)).toEqual([]));
      expect(await saved()).toEqual([]);
      fireEvent.click(list().getByRole("button", { name: "Undo: Party" }));
      expect(note()).toHaveTextContent("“Party” is back on the list.");
      expect(row("Party")).toHaveFocus();
    });

    it("that is dismissed is no longer due on the timeline", async () => {
      since(1);
      await open({ ...party, deadline: at(9) });
      await list().findByRole("button", { name: /^Dismiss Party/ });
      const marks = () => document.querySelectorAll(".due-end").length;
      expect(marks()).toBe(1);
      fireEvent.click(list().getByRole("button", { name: /^Dismiss Party/ }));
      expect(marks()).toBe(0);
      fireEvent.click(list().getByRole("button", { name: "Undo: Party" }));
      expect(marks()).toBe(1);
    });

    it("one check clears every time of day", async () => {
      await opened({ ...meeting, recurrence: { ...weekly, extraTimes: ["15:00"] } });
      expect(names()).toEqual(["Team meeting ×4, 4 not done"]);
      fireEvent.click(box("Team meeting"));
      expect(toggle()).toBeNull();
      fireEvent.click(list().getByRole("button", { name: "Undo: Team meeting" }));
      expect(names()).toEqual(["Team meeting ×4, 4 not done"]);
    });

    it("can be rescheduled, and last as long as before", async () => {
      await opened(party);
      fireEvent.click(list().getByRole("button", { name: "Reschedule Party" }));
      const dialog = within(screen.getByRole("dialog", { name: "Reschedule Party" }));
      const field = dialog.getByLabelText("New start");
      // The same time, today.
      expect(field).toHaveValue("2027-03-10T19:00");
      fireEvent.change(field, { target: { value: "" } });
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      expect(dialog.getByRole("alert")).toHaveTextContent("Choose a day and a time.");
      fireEvent.change(field, { target: { value: "2027-03-12T20:30" } });
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const [event] = (await listEvents(session)).events;
      expect([event!.startTime, event!.endTime]).toEqual([new Date(2027, 2, 12, 20, 30), new Date(2027, 2, 12, 23, 30)].map((d) => d.toISOString()));
      expect(toggle()).toBeNull();
      expect(note()).toHaveTextContent(/^“Party” is now on .*12.*8:30/);
    });

    it("of what repeats, only that one is rescheduled", async () => {
      await opened(meeting);
      fireEvent.click(list().getByRole("button", { name: "Reschedule Team meeting" }));
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByText(/Only this one moves\.$/)).toBeInTheDocument();
      // 9:00 has passed today.
      expect(dialog.getByLabelText("New start")).toHaveValue("2027-03-11T09:00");
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const [event] = (await listEvents(session)).events;
      expect(event!.startTime).toBe(at(9, 1));
      expect(event!.occurrenceOverrides).toEqual([{ occurrence: at(9, 8), startTime: at(9, 11), endTime: at(10, 11) }]);
      // The one before it is still left.
      expect(names()).toEqual(["Team meeting"]);
    });

    it("says so in the dialog when it can't be saved", async () => {
      await opened(party);
      fireEvent.click(list().getByRole("button", { name: "Reschedule Party" }));
      online = false;
      const dialog = within(screen.getByRole("dialog"));
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      expect(await dialog.findByRole("alert")).toBeInTheDocument();
      expect(dialog.getByLabelText("New start")).toHaveValue("2027-03-10T19:00");
    });

    it("that can only be viewed can be dismissed, and nothing else", async () => {
      since(1);
      const first = await open(party);
      viewOnly();
      first.unmount();
      clearKeyringCache();
      render(<Harness />);
      fireEvent.click(await list().findByRole("button", { name: /Did these happen/ }));
      await waitFor(() => expect(box("Party")).toHaveAttribute("aria-disabled", "true"));
      fireEvent.click(box("Party"));
      expect(note()).toHaveTextContent("Only people who can edit this can check it off.");
      expect(list().queryByRole("button", { name: "Reschedule Party" })).toBeNull();
      fireEvent.click(list().getByRole("button", { name: "Dismiss Party" }));
      expect(toggle()).toBeNull();
    });
  });

  it("undoing a check in its panel brings back that it was dismissed", async () => {
    since(1);
    const { ids } = await open({ title: "Post", startTime: at(9, 9) });
    fireEvent.click(await waitFor(() => list().getByRole("button", { name: "Dismiss Post" })));
    fireEvent.wheel(document.querySelector(".timeline-canvas")!, { deltaY: 400 });
    fireEvent.wheel(document.querySelector(".timeline-canvas")!, { deltaY: 400 });
    fireEvent.click(timelineName("Post"));
    const panel = within(screen.getByRole("dialog"));
    fireEvent.click(panel.getByRole("checkbox", { name: /^Done/ }));
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(note()).toHaveTextContent("“Post” is done."));
    fireEvent.click(list().getByRole("button", { name: "Undo: Post" }));
    expect(note()).toHaveTextContent("“Post” is dismissed.");
    expect(titles()).toEqual([]);
    expect(ids).toHaveLength(1);
  });

  it("a task can be dismissed too, and is asked about again once it gets another time", async () => {
    since(1);
    const { ids, unmount } = await open({ title: "Post", startTime: at(9, 8) });
    fireEvent.click(await waitFor(() => list().getByRole("button", { name: "Dismiss Post" })));
    expect(titles()).toEqual([]);
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    // From the timeline, where it still is.
    const onTimeline = within(screen.getByRole("region", { name: "Timeline" }));
    fireEvent.wheel(document.querySelector(".timeline-canvas")!, { deltaY: 400 });
    fireEvent.wheel(document.querySelector(".timeline-canvas")!, { deltaY: 400 });
    fireEvent.click(await onTimeline.findByRole("button", { name: /Post/ }));
    const panel = within(screen.getByRole("dialog"));
    fireEvent.change(panel.getByLabelText("Starts"), { target: { value: "2027-03-09T09:00" } });
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toEqual(["Post"]));
    expect(ids).toHaveLength(1);
    unmount();
  });

  it("begins with the day the account first has something, once", async () => {
    const { unmount } = await open({ title: "Old", startTime: at(9, 8) }, task("Pills", 8));
    const entry = () => server.contents<any>().entries.filter((e: any) => e.itemKind === "carry");
    await waitFor(() => expect(entry()).toEqual([{ itemKind: "carry", eventId: "carry", from: at(0) }]));
    expect(titles()).toEqual(["Pills"]);
    unmount();
    // The next day, also offline, and on a device that has no copy.
    vi.setSystemTime(new Date(2027, 2, 11, 12));
    online = false;
    const next = render(<Harness />);
    await waitFor(() => expect(titles()).toEqual(["Pills"]));
    next.unmount();
    online = true;
    localStorage.clear();
    saveSession(session);
    clearKeyringCache();
    render(<Harness />);
    await waitFor(() => expect(titles()).toEqual(["Pills"]));
    expect(entry()).toHaveLength(1);
  });

  it("on a new device, nothing looks missed before the check-offs are there", async () => {
    since(1);
    const first = await open({ title: "Breakfast", startTime: at(8, 5), recurrence: daily });
    fireEvent.click(await waitFor(() => box("Breakfast")));
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    first.unmount();
    localStorage.clear();
    saveSession(session);
    clearKeyringCache();
    vi.setSystemTime(new Date(2027, 2, 11, 12));
    // The file comes last.
    const file = server.contents<any>().entries.find((e: any) => e.itemKind === "checkoffs").file.eventId;
    const answer = server.fetch;
    server.fetch = async (url, init) => {
      if (`${url} ${init?.body}`.includes(file)) await new Promise((resolve) => setTimeout(resolve, 150));
      return answer(url, init);
    };
    const seen = new Set<string>();
    const observer = new MutationObserver(() => {
      for (const { textContent } of document.querySelectorAll(".task-list-title")) seen.add(textContent!);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    render(<Harness />);
    await waitFor(() => expect(localStorage.getItem(`schedule-app:event-cache:${session.userId}:carry`)).toBeTruthy());
    await waitFor(() => expect(row("Breakfast")).toBeInTheDocument());
    observer.disconnect();
    expect([...seen].filter((text) => text.includes("×"))).toEqual([]);
  });

  it("something added with an earlier start wasn't missed", async () => {
    since(1);
    await open(task("Dentist", 14));
    const form = within(screen.getByRole("form", { name: "New event" }));
    fireEvent.change(form.getByLabelText("Event title"), { target: { value: "Vitamins" } });
    fireEvent.change(form.getByLabelText("Start time"), { target: { value: "2027-03-05T08:00" } });
    fireEvent.click(form.getByRole("button", { name: /repeat/i }));
    fireEvent.click(form.getByRole("button", { name: /^Add/ }));
    await waitFor(() => expect(row("Vitamins")).toBeInTheDocument());
    expect(row("Vitamins")).not.toHaveTextContent("×");
  });
});
