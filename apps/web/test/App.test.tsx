import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.js";
import { saveSession } from "../src/lib/session.js";
import { stubCapabilityServer } from "./mockServer.js";
import { testSession } from "./testSession.js";

describe("App", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("shows the sign-in form when there is no saved session", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: /schedule/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/username/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
  });

  it("switches to the register form", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: /need an account/i }));
    expect(screen.getByRole("button", { name: /create account/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/display name/i)).toBeInTheDocument();
  });

  it("shows the schedule once a session is present, with a single sign-out", async () => {
    const session = testSession();
    localStorage.setItem("schedule-app:session", JSON.stringify(session));
    stubCapabilityServer(session);
    render(<App />);
    expect(await screen.findByText(/no events yet/i)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /sign out/i })).toHaveLength(1);
  });

  it("signing out returns to the sign-in form", async () => {
    const session = testSession();
    localStorage.setItem("schedule-app:session", JSON.stringify(session));
    stubCapabilityServer(session);
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: /sign out/i }));
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
    expect(localStorage.getItem("schedule-app:session")).toBeNull();
  });

  const EVENT = {
    id: "00000000-0000-4000-8000-0000000000e1",
    content: { title: "Private appointment", startTime: new Date().toISOString() },
  };

  it("signing out removes the events from the device, and keeps connections", async () => {
    const session = testSession();
    saveSession(session);
    localStorage.setItem(`schedule-app:connections:${session.userId}`, "[]");
    stubCapabilityServer(session, [EVENT]);
    render(<App />);
    await waitFor(() => expect(JSON.stringify(localStorage)).toContain("Private appointment"));
    await userEvent.click(screen.getByRole("button", { name: /sign out/i }));
    expect(Object.keys(localStorage)).toEqual([`schedule-app:connections:${session.userId}`]);
  });

  it("a refresh still under way when signing out doesn't bring them back", async () => {
    const session = testSession();
    saveSession(session);
    const answer = stubCapabilityServer(session, [EVENT]);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const finished = vi.fn();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/batch-read")) return answer(url, init);
      await held;
      const response = await answer(url, init);
      return { ...response, json: async () => response.json().finally(() => setTimeout(finished)) };
    });
    render(<App />);
    await waitFor(() => expect(answer).toHaveBeenCalledWith("/api/keyring", expect.anything()));
    await userEvent.click(screen.getByRole("button", { name: /sign out/i }));
    release();
    await waitFor(() => expect(finished).toHaveBeenCalled());
    expect(JSON.stringify(localStorage)).not.toContain("Private appointment");
  });

  it("removes events left by an earlier version when nobody is signed in", () => {
    localStorage.setItem("schedule-app:event-cache:someone", "[]");
    render(<App />);
    expect(localStorage).toHaveLength(0);
  });
});
