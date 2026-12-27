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

  describe("when the session has ended", () => {
    const ENDED = /your session has ended/i;
    const unauthorized = { ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) };

    /** Answers normally until `end`, then refuses this session's token. */
    function stubEndingSession(session = testSession()) {
      saveSession(session);
      const answer = stubCapabilityServer(session, [EVENT]);
      let ended = false;
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        const { authorization } = (init?.headers ?? {}) as Record<string, string>;
        if (ended && authorization === `Bearer ${session.token}`) return unauthorized;
        return answer(url, init);
      });
      return { session, end: () => (ended = true) };
    }

    it("says so on opening, not that the device is offline, and keeps the events in view", async () => {
      const { session, end } = stubEndingSession();
      localStorage.setItem(
        `schedule-app:event-cache:${session.userId}`,
        JSON.stringify([{ id: EVENT.id, ...EVENT.content, canEdit: true }])
      );
      end();
      render(<App />);
      expect(await screen.findByText(ENDED)).toBeInTheDocument();
      expect(screen.queryByText(/offline/i)).not.toBeInTheDocument();
      expect(screen.queryByText("Unauthorized")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Private appointment" })).toBeInTheDocument();
    });

    it("doesn't claim there are no events when none are stored here", async () => {
      stubEndingSession().end();
      render(<App />);
      expect(await screen.findByText(ENDED)).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByText(/loading/i)).not.toBeInTheDocument());
      expect(screen.queryByText(/no events yet/i)).not.toBeInTheDocument();
    });

    it("says so when it ends while the page is open, also for what the header does", async () => {
      const { end } = stubEndingSession();
      render(<App />);
      await screen.findByRole("button", { name: "Private appointment" });
      end();
      await userEvent.click(screen.getByRole("button", { name: "Invite code" }));
      await userEvent.click(screen.getByRole("button", { name: "Replace this code" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(ENDED);
      expect(screen.getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
    });

    it("keeps a new event that couldn't be saved in the form", async () => {
      const { end } = stubEndingSession();
      render(<App />);
      await screen.findByRole("button", { name: "Private appointment" });
      end();
      await userEvent.type(screen.getByLabelText(/event title/i), "Lunch");
      await userEvent.click(screen.getByRole("button", { name: "Add event" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(ENDED);
      expect(screen.getByLabelText(/event title/i)).toHaveValue("Lunch");
    });

    it("leads back to signing in, with the username filled in", async () => {
      stubEndingSession().end();
      render(<App />);
      await userEvent.click(await screen.findByRole("button", { name: "Sign in again" }));
      expect(screen.getByLabelText(/username/i)).toHaveValue("ada");
      expect(screen.getByLabelText(/password/i)).toHaveFocus();
      expect(localStorage.getItem("schedule-app:session")).toBeNull();
    });

    it("uses a newer session from another tab instead of ending it", async () => {
      const { session, end } = stubEndingSession();
      end();
      render(<App />);
      const button = await screen.findByRole("button", { name: "Sign in again" });
      const newer = { ...session, token: "newer" };
      saveSession(newer);
      await userEvent.click(button);
      expect(await screen.findByRole("button", { name: "Private appointment" })).toBeInTheDocument();
      expect(screen.queryByText(ENDED)).not.toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem("schedule-app:session")!)).toEqual(newer);
    });
  });
});
