import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Schedule } from "../src/components/Schedule.js";
import { useEvents } from "../src/hooks/useEvents.js";
import { createEvent, listEvents } from "../src/lib/events.js";
import { carryingFrom, clearKeyringCache, mutateKeyring } from "../src/lib/keyring.js";
import { saveSession, type Session } from "../src/lib/session.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

let session: Session;
let server: ReturnType<typeof keyringServer>;
const Harness = () => <Schedule session={session} data={useEvents(session)} />;

async function open(...titles: string[]) {
  clearKeyringCache();
  session = testSession();
  saveSession(session);
  server = keyringServer(session);
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => server.fetch(url, init));
  for (const title of titles) await createEvent(session, { title }, { add: ["default-work"], remove: [], create: [] });
}
async function show() {
  render(<Harness />);
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
}
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const form = () => within(screen.getByRole("form", { name: "New event" }));
const row = (title: string) =>
  within(screen.getByRole("list", { name: "Goals" })).getByRole("button", { name: new RegExp(`^${title}`) });
const manager = () => within(screen.getByRole("dialog", { name: "Your tags" }));
/** Opens the part of the form with the tags. */
const unfold = (part: ReturnType<typeof form>) => fireEvent.click(part.getByRole("button", { name: /^Tags/ }));
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

describe("tags on an item", () => {
  it("are set when adding it, a new one included, and shown in the list by name", async () => {
    await open();
    await show();
    type(form().getByLabelText("Event title"), "Swim");
    fireEvent.click(form().getByRole("checkbox", { name: /^No time/ }));
    unfold(form());
    fireEvent.click(form().getByRole("checkbox", { name: "life" }));
    type(form().getByLabelText("New tag"), "Gym");
    // Enter adds the tag, not the item.
    fireEvent.keyDown(form().getByLabelText("New tag"), { key: "Enter" });
    expect(form().getByRole("checkbox", { name: "Gym" })).toBeChecked();
    expect(form().getByText("Tag “Gym” added.")).toHaveAttribute("role", "status");
    expect(form().getByLabelText("New tag")).toHaveValue("");
    type(form().getByLabelText("New tag"), "Pool");
    fireEvent.click(form().getByRole("button", { name: "Add goal" }));
    await waitFor(() => expect(row("Swim")).toHaveAccessibleName(/tags: ?life ?, ?Gym ?, ?Pool$/));
    // The next one has none.
    await waitFor(() => expect(form().getByRole("checkbox", { name: "Gym" })).not.toBeChecked());
    expect(form().getByRole("checkbox", { name: "life" })).not.toBeChecked();
  });

  it("are changed in the panel without saving the event again", async () => {
    await open("Swim");
    // Saved the first time an account is opened, which would be counted.
    await carryingFrom(session, new Date());
    await show();
    fireEvent.click(row("Swim"));
    const panel = within(screen.getByRole("dialog", { name: "Edit Swim" }));
    expect(panel.getByRole("button", { name: /^Tags/ })).toHaveTextContent(/^Tags: work/);
    unfold(panel);
    expect(panel.getByRole("checkbox", { name: "work" })).toBeChecked();
    fireEvent.click(panel.getByRole("checkbox", { name: "work" }));
    fireEvent.click(panel.getByRole("checkbox", { name: "birthdays" }));
    server.requests.length = 0;
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(row("Swim")).toHaveAccessibleName(/tag: ?birthdays$/));
    expect(server.requests.filter((r) => r.method === "PUT").map((r) => r.url)).toEqual(["/api/keyring"]);
  });

  it("can be changed on something that can only be viewed", async () => {
    await open("Swim");
    await mutateKeyring(session, (entries) => entries.map(({ editToken: _, ...entry }) => entry));
    await show();
    fireEvent.click(row("Swim"));
    const panel = within(screen.getByRole("dialog", { name: "View Swim" }));
    unfold(panel);
    expect(panel.getByRole("checkbox", { name: "life" })).toBeEnabled();
    fireEvent.click(panel.getByRole("checkbox", { name: "life" }));
    fireEvent.click(panel.getByRole("button", { name: "Save tags" }));
    await waitFor(() => expect(row("Swim")).toHaveAccessibleName(/tags: ?work ?, ?life$/));
  });

  it("can be taken off again after the event itself couldn't be saved", async () => {
    await open("Swim");
    await show();
    fireEvent.click(row("Swim"));
    const panel = within(screen.getByRole("dialog", { name: "Edit Swim" }));
    unfold(panel);
    fireEvent.click(panel.getByRole("checkbox", { name: "life" }));
    type(panel.getByLabelText("New tag"), "Gym");
    type(panel.getByLabelText("Title"), "Swimming");
    server.beforeSave = () => Promise.reject(new Error("No connection"));
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    expect(await panel.findByRole("alert")).toBeInTheDocument();
    expect((await listEvents(session)).events[0]!.privateDetails!.tags).toHaveLength(3);

    // Listed once, though it was new here.
    expect(panel.getAllByRole("checkbox", { name: "Gym" })).toHaveLength(1);
    for (const name of ["life", "Gym"]) {
      expect(panel.getByRole("checkbox", { name })).toBeChecked();
      fireEvent.click(panel.getByRole("checkbox", { name }));
    }
    server.beforeSave = async () => {};
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(row("Swimming")).toHaveAccessibleName(/tag: ?work$/));
  });

  it("a name that is too long is refused, and nothing is saved", async () => {
    await open("Swim");
    await show();
    fireEvent.click(row("Swim"));
    const panel = within(screen.getByRole("dialog", { name: "Edit Swim" }));
    expect(panel.getByRole("button", { name: /^Tags/ })).toHaveTextContent(/^Tags: work/);
    unfold(panel);
    type(panel.getByLabelText("New tag"), "x".repeat(41));
    server.requests.length = 0;
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    expect(panel.getByRole("alert")).toHaveTextContent("at most 40 characters");
    expect(server.requests).toEqual([]);
  });
});

describe("managing tags", () => {
  const openManager = () => fireEvent.click(screen.getByRole("button", { name: "Manage tags" }));

  it("says who sees tags, and what changing one does where it is shared", async () => {
    await open("Swim");
    await show();
    openManager();
    const only = "Only you see these, unless you share an item’s tags.";
    expect(manager().getByText(only)).toBeInTheDocument();
    cleanup();

    await createEvent(session, { title: "Trip", tags: ["work"] });
    await show();
    openManager();
    expect(manager().getByText(`${only} Renaming or deleting one here doesn’t change it where it is shared.`)).toBeInTheDocument();
    // And that is so.
    fireEvent.click(manager().getByRole("button", { name: "Delete work" }));
    fireEvent.click(manager().getByRole("button", { name: /^Delete( tag)?$/ }));
    await waitFor(() => expect(manager().getByRole("status")).toHaveTextContent("Tag “work” deleted."));
    const { events } = await listEvents(session);
    expect(events.find((e) => e.title === "Trip")!.tags).toEqual(["work"]);
    expect(events.find((e) => e.title === "Swim")!.privateDetails?.tags ?? []).toEqual([]);

    fireEvent.click(manager().getByRole("button", { name: "Close" }));
    fireEvent.click(row("Trip"));
    const panel = within(screen.getByRole("dialog", { name: "Edit Trip" }));
    unfold(panel);
    expect(panel.getByRole("group", { name: "Only you see your tags, unless you share them." })).toBeInTheDocument();
  });

  it("renames one everywhere at once", async () => {
    await open("Swim", "Run");
    await show();
    openManager();
    expect(manager().getAllByRole("listitem")[0]).toHaveTextContent(/^work 2 items/);
    fireEvent.click(manager().getByRole("button", { name: "Rename work" }));
    const field = manager().getByLabelText("New name for work");
    expect(field).toHaveFocus();
    type(field, "LIFE");
    fireEvent.click(manager().getByRole("button", { name: "Save" }));
    expect(manager().getByRole("alert")).toHaveTextContent("You already have a tag called “life”.");
    type(field, "Job");
    fireEvent.click(manager().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(manager().getByRole("button", { name: "Rename Job" })).toHaveFocus());
    expect(manager().getByRole("status")).toHaveTextContent("“work” is now “Job”.");
    fireEvent.click(manager().getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Manage tags" })).toHaveFocus();
    for (const title of ["Swim", "Run"]) expect(row(title)).toHaveAccessibleName(/tag: ?Job$/);
    unfold(form());
    expect(form().getByRole("checkbox", { name: "Job" })).toBeInTheDocument();
  });

  it("says how many items have one before deleting it, and keeps them", async () => {
    await open("Swim", "Run");
    await show();
    openManager();
    fireEvent.click(manager().getByRole("button", { name: "Delete work" }));
    expect(manager().getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(manager().getByText("Delete “work”? 2 items have it. The items stay, without this tag.")).toBeInTheDocument();
    fireEvent.click(manager().getByRole("button", { name: "Cancel" }));
    expect(manager().getByRole("button", { name: "Delete work" })).toHaveFocus();
    fireEvent.click(manager().getByRole("button", { name: "Delete work" }));
    fireEvent.click(manager().getByRole("button", { name: "Delete tag" }));
    await waitFor(() => expect(manager().getByRole("status")).toHaveTextContent("Tag “work” deleted."));
    expect(manager().getByRole("button", { name: "Rename life" })).toHaveFocus();
    const { events, tags } = await listEvents(session);
    expect(events.map((e) => [e.title, e.privateDetails])).toEqual([["Swim", undefined], ["Run", undefined]]);
    expect(tags.map((t) => t.name)).toEqual(["life", "birthdays"]);
  });

  it("adds one, and says why when it can't be saved", async () => {
    await open();
    await show();
    openManager();
    type(manager().getByLabelText("New tag"), "Gym");
    fireEvent.click(manager().getByRole("button", { name: "Add tag" }));
    await waitFor(() => expect(manager().getByRole("status")).toHaveTextContent("Tag “Gym” added."));
    vi.stubGlobal("fetch", () => Promise.reject(new Error("No connection")));
    type(manager().getByLabelText("New tag"), "Pool");
    fireEvent.click(manager().getByRole("button", { name: "Add tag" }));
    expect(await manager().findByRole("alert")).toBeInTheDocument();
    expect(manager().getByLabelText("New tag")).toHaveValue("Pool");
    // It isn't said again about something else.
    fireEvent.click(manager().getByRole("button", { name: "Rename Gym" }));
    expect(manager().queryByRole("alert")).toBeNull();
  });
});
