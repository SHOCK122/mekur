import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { clearKeyringCache } from "../src/lib/keyring.js";
import { loadSession, saveSession, type Session } from "../src/lib/session.js";
import { stateIn } from "../src/lib/stateFile.js";
import { addChange, knownCheckoffs, syncCheckoffs, waitingChanges } from "../src/lib/stateFileSync.js";
import { keyringServer } from "./keyringServer.js";
import { testSession } from "./testSession.js";

let session: Session;
let server: ReturnType<typeof keyringServer>;
let online: boolean;
const check = (item: string) => addChange(session, knownCheckoffs(session), { item, state: "done" });
const signOut = () => userEvent.click(screen.getByRole("button", { name: "Sign out" }));
const dialog = () => screen.queryByRole("dialog", { name: "Sign out" });

beforeEach(() => {
  localStorage.clear();
  clearKeyringCache();
  session = testSession();
  saveSession(session);
  server = keyringServer(session);
  online = true;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/inbox") return { ok: true, status: 200, json: async () => ({ messages: [] }) };
    if (!online) throw new TypeError("Failed to fetch");
    return server.fetch(url, init);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open() {
  const view = render(<App />);
  await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  return view;
}

describe("signing out with check-offs waiting", () => {
  it("saves them first, without asking", async () => {
    await open();
    check("x");
    await signOut();
    await waitFor(() => expect(loadSession()).toBeNull());
    expect(dialog()).toBeNull();
    expect(waitingChanges(session)).toEqual([]);
    saveSession(session);
    expect(stateIn((await syncCheckoffs(session)).file, "x")).toBe("done");
  });

  it("asks when that fails, and can stay", async () => {
    await open();
    online = false;
    check("x");
    check("y");
    await signOut();
    await waitFor(() => expect(screen.getByText(/2 changes .* couldn’t be saved/)).toBeInTheDocument());
    const stay = screen.getByRole("button", { name: "Stay signed in" });
    expect(stay).toHaveFocus();
    await userEvent.click(stay);
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign out" })).toHaveFocus());
    expect(dialog()).toBeNull();
    expect(loadSession()).not.toBeNull();
    expect(waitingChanges(session)).toHaveLength(2);
  });

  it("can keep them: they can't be read, and are saved after signing in again", async () => {
    const view = await open();
    online = false;
    check("SECRET-ITEM");
    await signOut();
    await userEvent.click(await screen.findByRole("button", { name: "Sign out and keep it" }));
    expect(loadSession()).toBeNull();
    const left = JSON.stringify(localStorage);
    expect(left).not.toContain("SECRET");
    expect(left).not.toContain(session.encryptionKey);
    expect(waitingChanges(session)).toHaveLength(1);
    view.unmount();

    // Someone else here neither sees nor sends it.
    online = true;
    const other = { ...testSession(), userId: "someone-else" };
    saveSession(other);
    const theirs = vi.fn(keyringServer(other).fetch);
    const mine = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (url === "/api/inbox" ? mine(url, init) : theirs(url, init)));
    const second = await open();
    await signOut();
    expect(loadSession()).toBeNull();
    expect(theirs.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    second.unmount();

    vi.stubGlobal("fetch", mine);
    saveSession(session);
    await open();
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
    expect(stateIn(knownCheckoffs(session), "SECRET-ITEM")).toBe("done");
  });

  it("can discard them", async () => {
    await open();
    online = false;
    check("x");
    await signOut();
    await userEvent.click(await screen.findByRole("button", { name: "Sign out and discard it" }));
    expect(loadSession()).toBeNull();
    expect(waitingChanges(session)).toEqual([]);
    expect(Object.keys(localStorage).filter((key) => key.includes("waiting"))).toEqual([]);
  });

  it("asks when saving takes too long, and staying meanwhile stops it from signing out", async () => {
    await open();
    check("x");
    let release = () => {};
    server.beforeSave = () => new Promise<void>((resolve) => (release = resolve));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByText(/Saving 1 change /)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /discard/ })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(screen.getByText(/1 change .* couldn’t be saved/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    release();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(waitingChanges(session)).toEqual([]);
    expect(loadSession()).not.toBeNull();
  });

  it("an ended session keeps them", async () => {
    await open();
    check("x");
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 401, json: async () => ({}) }));
    fireEvent(window, new Event("online"));
    await userEvent.click(await screen.findByRole("button", { name: "Sign in again" }));
    expect(loadSession()).toBeNull();
    expect(waitingChanges(session)).toHaveLength(1);
    vi.stubGlobal("fetch", answer);
  });

  it("saves what waits when the network is back", async () => {
    await open();
    online = false;
    check("x");
    fireEvent(window, new Event("offline"));
    online = true;
    fireEvent(window, new Event("online"));
    await waitFor(() => expect(waitingChanges(session)).toEqual([]));
  });
});
