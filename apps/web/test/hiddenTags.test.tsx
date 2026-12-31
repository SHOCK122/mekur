import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { createEvent } from "../src/lib/events.js";
import { clearKeyringCache, deleteTag } from "../src/lib/keyring.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { currentlyHidden, DEFAULT_TAGS, hiddenWithout, isHidden, loadHiddenTags, NO_TAG } from "../src/lib/tags.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

const [WORK, LIFE] = ["default-work", "default-life"];
const tags = [...DEFAULT_TAGS];

describe("what is hidden", () => {
  it("an item is shown while any of its tags is", () => {
    const hidden = new Set([WORK, NO_TAG]);
    expect(isHidden([WORK], hidden, tags)).toBe(true);
    expect(isHidden([WORK, LIFE], hidden, tags)).toBe(false);
    for (const none of [undefined, [], ["deleted"]]) {
      expect(isHidden(none, hidden, tags)).toBe(true);
      expect(isHidden(none, new Set([WORK]), tags)).toBe(false);
    }
    expect(hiddenWithout([WORK], hidden, tags)).toEqual([NO_TAG]);
    expect(hiddenWithout(undefined, hidden, tags)).toEqual([WORK]);
  });

  it("without a hidden tag that was deleted, items with no tag are shown", () => {
    expect([...currentlyHidden([WORK, NO_TAG], tags)]).toEqual([WORK, NO_TAG]);
    expect([...currentlyHidden([WORK, "deleted", NO_TAG], tags)]).toEqual([WORK]);
  });

  it("damaged storage hides nothing", () => {
    for (const stored of ["{", "{}", "null", "[1]"]) {
      localStorage.setItem("schedule-app:hidden-tags:u", stored);
      expect(loadHiddenTags("u")).toEqual([]);
    }
    localStorage.clear();
  });
});

describe("the schedule", () => {
  let session: Session;
  const Harness = () => <Schedule session={session} data={useEvents(session)} />;
  const filter = () => within(screen.getByRole("group", { name: "Show" }));
  const toggle = (name: string) => fireEvent.click(filter().getByRole("checkbox", { name }));
  const only = (name: string) => fireEvent.click(filter().getByRole("button", { name }));
  const goals = () => {
    const list = screen.queryByRole("list", { name: "Goals" });
    return list ? within(list).getAllByRole("button", { name: /^(?!Arrange )/ }).map((row) => row.textContent!.match(/^[A-Z][a-z]+/)![0]) : [];
  };
  const onTimeline = () => within(screen.getByRole("region", { name: "Timeline" })).queryByRole("button", { name: "Meeting" });
  const note = () => screen.queryByText(/hidden by this\.$/)?.textContent ?? null;
  const tagged = (...add: string[]) => ({ add, remove: [], create: [] });
  async function show() {
    const view = render(<Harness />);
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
    return view;
  }

  beforeEach(async () => {
    clearKeyringCache();
    session = testSession();
    saveSession(session);
    const server = keyringServer(session);
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => server.fetch(url, init));
    await createEvent(session, { title: "Report" }, tagged(WORK!));
    await createEvent(session, { title: "Party" }, tagged(WORK!, LIFE!));
    await createEvent(session, { title: "Swim" }, tagged(LIFE!));
    await createEvent(session, { title: "Loose" });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("everything but work, only work, and everything again", async () => {
    await show();
    expect(note()).toBeNull();
    toggle("work");
    expect(goals()).toEqual(["Party", "Swim", "Loose"]);
    expect(note()).toBe("1 item is hidden by this.");
    only("Only work");
    expect(goals()).toEqual(["Report", "Party"]);
    expect(note()).toBe("2 items are hidden by this.");
    only("Only items with no tag");
    expect(goals()).toEqual(["Loose"]);
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(goals()).toHaveLength(4);
    expect(note()).toBeNull();
    expect(filter().getByRole("checkbox", { name: "work" })).toHaveFocus();
    toggle("birthdays");
    expect(note()).toBe("No items are hidden by this.");
  });

  it("hides from the timeline too, and says so for today", async () => {
    // Now is always in view, and today.
    await createEvent(session, { title: "Meeting", startTime: new Date().toISOString() }, tagged(WORK!));
    await show();
    expect(onTimeline()).toBeInTheDocument();
    toggle("work");
    expect(onTimeline()).toBeNull();
    expect(screen.getByText("What is on today is hidden.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing on today.")).toBeNull();
  });

  it("is remembered here, for this account", async () => {
    const view = await show();
    only("Only life");
    view.unmount();
    await show();
    expect(goals()).toEqual(["Party", "Swim"]);
    expect(loadHiddenTags("someone-else")).toEqual([]);
  });

  it("says where an item went that was added while hidden, and shows it", async () => {
    await show();
    only("Only work");
    const form = within(screen.getByRole("form", { name: "New event" }));
    fireEvent.change(form.getByLabelText("Event title"), { target: { value: "Extra" } });
    fireEvent.click(form.getByRole("checkbox", { name: /^No time/ }));
    fireEvent.click(form.getByRole("button", { name: "Add goal" }));
    await screen.findByText("Added to your goals, but hidden by its tags");
    expect(goals()).toEqual(["Report", "Party"]);
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(goals()).toEqual(["Report", "Party", "Loose", "Extra"]);
    expect(document.activeElement).toHaveTextContent(/^Extra/);
  });

  it("says so when a change of tags hides an item, and only then", async () => {
    await show();
    toggle("life");
    const retag = async (name: string) => {
      const row = within(screen.getByRole("list", { name: "Goals" })).getByRole("button", { name: /^Report/ });
      fireEvent.click(row);
      const panel = within(screen.getByRole("dialog", { name: "Edit Report" }));
      fireEvent.click(panel.getByRole("button", { name: /^Tags/ }));
      for (const tag of name.split(" ")) fireEvent.click(panel.getByRole("checkbox", { name: tag }));
      fireEvent.click(panel.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };
    await retag("birthdays");
    expect(screen.queryByText(/^Saved/)).toBeNull();
    await retag("work birthdays life");
    expect(await screen.findByText("Saved, but hidden by its tags")).toBeInTheDocument();
    expect(goals()).not.toContain("Report");
  });

  it("deleting a tag leaves none of its items hidden", async () => {
    await show();
    only("Only life");
    expect(goals()).toEqual(["Party", "Swim"]);
    fireEvent.click(screen.getByRole("button", { name: "Manage tags" }));
    const dialog = within(screen.getByRole("dialog", { name: "Your tags" }));
    fireEvent.click(dialog.getByRole("button", { name: "Delete work" }));
    fireEvent.click(dialog.getByRole("button", { name: "Delete tag" }));
    await waitFor(() => expect(goals()).toEqual(["Report", "Party", "Swim", "Loose"]));
  });

  it("nor does deleting every tag on another device while only those without are hidden", async () => {
    const view = await show();
    toggle("no tag");
    expect(goals()).toEqual(["Report", "Party", "Swim"]);
    view.unmount();
    for (const { id } of DEFAULT_TAGS) await deleteTag(session, id);
    await show();
    await waitFor(() => expect(goals()).toEqual(["Report", "Party", "Swim", "Loose"]));
    expect(screen.queryByRole("group", { name: "Show" })).toBeNull();
  });

  it("nor does deleting it on another device, or one that was shown", async () => {
    const view = await show();
    only("Only life");
    view.unmount();
    await deleteTag(session, WORK!);
    const again = await show();
    await waitFor(() => expect(goals()).toEqual(["Report", "Party", "Swim", "Loose"]));
    only("Only life");
    expect(goals()).toEqual(["Party", "Swim"]);
    fireEvent.click(screen.getByRole("button", { name: "Manage tags" }));
    const dialog = within(screen.getByRole("dialog", { name: "Your tags" }));
    fireEvent.click(dialog.getByRole("button", { name: "Delete life" }));
    fireEvent.click(dialog.getByRole("button", { name: "Delete tag" }));
    await waitFor(() => expect(goals()).toHaveLength(4));
    again.unmount();
  });
});
