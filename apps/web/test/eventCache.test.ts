import { describe, it, expect, beforeEach } from "vitest";
import { clearEventCaches, saveEventCache, loadEventCache } from "../src/lib/eventCache.js";
import { clearSession, saveSession } from "../src/lib/session.js";
import { testSession } from "./testSession.js";

const signIn = (userId: string) => saveSession({ ...testSession(), userId });

describe("eventCache", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns null when nothing has been cached for a user", () => {
    expect(loadEventCache("user-1")).toBeNull();
  });

  it("round-trips a saved event list", () => {
    const events = [
      {
        id: "e1",
        title: "Standup",
        startTime: "2026-08-01T09:00:00.000Z",
        endTime: "2026-08-01T09:15:00.000Z",
        canEdit: true,
      },
    ];
    signIn("user-1");
    saveEventCache("user-1", events);
    expect(loadEventCache("user-1")).toEqual(events);
  });

  it("keeps caches for different users separate", () => {
    signIn("user-1");
    saveEventCache("user-1", [{ id: "a", title: "A", startTime: "2026-08-01T09:00:00.000Z", canEdit: true }]);
    signIn("user-2");
    saveEventCache("user-2", [{ id: "b", title: "B", startTime: "2026-08-01T09:00:00.000Z", canEdit: true }]);
    expect(loadEventCache("user-1")?.[0].title).toBe("A");
    expect(loadEventCache("user-2")?.[0].title).toBe("B");
  });

  it("stores nothing for an account that isn't signed in", () => {
    const events = [{ id: "a", title: "A", startTime: "2026-08-01T09:00:00.000Z", canEdit: true }];
    saveEventCache("user-1", events);
    signIn("user-2");
    saveEventCache("user-1", events);
    clearSession();
    saveEventCache("user-2", events);
    expect(localStorage).toHaveLength(0);
  });

  it("clears every account's events and nothing else", () => {
    for (const user of ["user-1", "user-2"]) localStorage.setItem(`schedule-app:event-cache:${user}`, "[]");
    localStorage.setItem("schedule-app:connections:user-1", "[]");
    clearEventCaches();
    expect(Object.keys(localStorage)).toEqual(["schedule-app:connections:user-1"]);
  });
});
