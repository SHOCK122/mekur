import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.js";
import * as scheduleModule from "../src/components/Schedule.js";
import {
  enablePushNotifications,
  getExistingSubscription,
  isPushSupported,
  urlBase64ToUint8Array,
} from "../src/lib/push.js";
import { NotificationToggle } from "../src/components/NotificationToggle.js";
import type { Session } from "../src/lib/session.js";
import { stubCapabilityServer } from "./mockServer.js";
import { testSession } from "./testSession.js";

const session: Session = {
  userId: "u1",
  username: "ada",
  token: "t",
  encryptionKey: "k",
  identityPublicKey: "pub",
  identitySecretKey: "sec",
};

/** Installs a fake serviceWorker/PushManager/Notification environment,
 * since jsdom has none of these. Returns handles so tests can assert on
 * what the code actually called. */
function stubPushEnvironment(options: {
  existingSubscription?: { endpoint: string; unsubscribe: () => Promise<boolean> } | null;
  permission?: NotificationPermission;
  shown?: { close: () => void }[];
} = {}) {
  const subscribeMock = vi.fn().mockResolvedValue({
    endpoint: "https://push.example.com/new-device",
    toJSON: () => ({
      endpoint: "https://push.example.com/new-device",
      keys: { p256dh: "p256dh-value", auth: "auth-value" },
    }),
  });
  const getSubscriptionMock = vi.fn().mockResolvedValue(options.existingSubscription ?? null);
  const requestPermissionMock = vi.fn().mockResolvedValue(options.permission ?? "granted");

  vi.stubGlobal("navigator", {
    ...navigator,
    serviceWorker: {
      ready: Promise.resolve({
        pushManager: { subscribe: subscribeMock, getSubscription: getSubscriptionMock },
        getNotifications: async () => options.shown ?? [],
      }),
    },
  });
  vi.stubGlobal("PushManager", function PushManager() {});
  vi.stubGlobal("Notification", { requestPermission: requestPermissionMock });

  return { subscribeMock, getSubscriptionMock, requestPermissionMock };
}

describe("urlBase64ToUint8Array", () => {
  it("decodes a base64url string with URL-safe characters", () => {
    // "-_" are the base64url substitutes for "+/" -- decoding must handle
    // them, since real VAPID keys routinely contain them.
    const decoded = urlBase64ToUint8Array("qUFTF3lXxouxuo_n0kPvwpMn2Ehl3W51M8Aw3vap5QQ");
    expect(decoded).toBeInstanceOf(Uint8Array);
    expect(decoded.length).toBe(32); // VAPID private keys are 32 bytes
  });

  it("handles missing padding", () => {
    expect(() => urlBase64ToUint8Array("YWJj")).not.toThrow();
    expect(() => urlBase64ToUint8Array("YWJjZA")).not.toThrow();
  });
});

describe("isPushSupported", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns false when the browser lacks push APIs (as jsdom does by default)", () => {
    expect(isPushSupported()).toBe(false);
  });

  it("returns true once the push APIs are present", () => {
    stubPushEnvironment();
    expect(isPushSupported()).toBe(true);
  });
});

describe("NotificationToggle", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders nothing at all when push isn't supported, rather than a broken button", () => {
    const { container } = render(<NotificationToggle session={session} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("offers to turn notifications on when there's no existing subscription", async () => {
    stubPushEnvironment({ existingSubscription: null });
    render(<NotificationToggle session={session} />);
    expect(await screen.findByRole("button", { name: /turn on notifications/i })).toBeInTheDocument();
  });

  it("shows the off-switch when a subscription already exists", async () => {
    stubPushEnvironment({
      existingSubscription: { endpoint: "https://push.example.com/x", unsubscribe: vi.fn() },
    });
    render(<NotificationToggle session={session} />);
    expect(await screen.findByRole("button", { name: /turn off notifications/i })).toBeInTheDocument();
  });

  it("subscribes and registers the subscription with the server when turned on", async () => {
    const { subscribeMock, requestPermissionMock } = stubPushEnvironment({ existingSubscription: null });
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/push/vapid-public-key") {
        return { ok: true, json: async () => ({ publicKey: "qUFTF3lXxouxuo_n0kPvwpMn2Ehl3W51M8Aw3vap5QQ" }) };
      }
      return { ok: true, status: 204, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<NotificationToggle session={session} />);
    await user.click(await screen.findByRole("button", { name: /turn on notifications/i }));

    await waitFor(() => expect(subscribeMock).toHaveBeenCalled());
    expect(requestPermissionMock).toHaveBeenCalled();

    const postCall = fetchMock.mock.calls.find((c) => c[0] === "/api/push-subscriptions");
    expect(postCall).toBeDefined();
    const sent = JSON.parse(postCall![1].body);
    expect(sent.endpoint).toBe("https://push.example.com/new-device");
    expect(sent.keys).toEqual({ p256dh: "p256dh-value", auth: "auth-value" });

    expect(await screen.findByRole("button", { name: /turn off notifications/i })).toBeInTheDocument();
  });

  it("shows a friendly error instead of crashing when permission is denied", async () => {
    stubPushEnvironment({ existingSubscription: null, permission: "denied" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));

    const user = userEvent.setup();
    render(<NotificationToggle session={session} />);
    await user.click(await screen.findByRole("button", { name: /turn on notifications/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/permission was not granted/i);
    // Still offering to turn on -- the state didn't silently flip.
    expect(screen.getByRole("button", { name: /turn on notifications/i })).toBeInTheDocument();
  });

  it("unsubscribes and tells the server when turned off", async () => {
    const unsubscribeMock = vi.fn().mockResolvedValue(true);
    stubPushEnvironment({
      existingSubscription: { endpoint: "https://push.example.com/old-device", unsubscribe: unsubscribeMock },
    });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<NotificationToggle session={session} />);
    await user.click(await screen.findByRole("button", { name: /turn off notifications/i }));

    await waitFor(() => expect(unsubscribeMock).toHaveBeenCalled());
    const deleteCall = fetchMock.mock.calls.find((c) => c[1]?.method === "DELETE");
    expect(deleteCall).toBeDefined();
    expect(JSON.parse(deleteCall![1].body).endpoint).toBe("https://push.example.com/old-device");
  });
});

describe("signing out", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  const endpoint = "https://push.example.com/this-device";

  /** The app, signed in, on a browser that holds a subscription until it is
   * unsubscribed. `answer` is the server's to removing it. */
  function signedIn(
    unsubscribe: () => Promise<boolean> = async () => true,
    answer: () => Promise<unknown> = async () => ({ ok: true, status: 204, json: async () => ({}) })
  ) {
    const account = testSession();
    localStorage.setItem("schedule-app:session", JSON.stringify(account));
    const held = {
      endpoint,
      unsubscribe: vi.fn(async () => {
        const done = await unsubscribe();
        push.getSubscriptionMock.mockResolvedValue(null);
        return done;
      }),
    };
    const shown = { close: vi.fn() };
    const push = stubPushEnvironment({ existingSubscription: held, shown: [shown] });
    const server = stubCapabilityServer(account);
    const other = server.getMockImplementation()!;
    server.mockImplementation((url: string, init?: RequestInit) =>
      url === "/api/push-subscriptions" ? answer() : other(url, init)
    );
    const removals = () => server.mock.calls.filter((c) => c[0] === "/api/push-subscriptions");
    return { account, held, shown, push, removals };
  }

  async function signOut() {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /sign out/i }));
    // At once, whatever happens in the background.
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
    expect(localStorage.getItem("schedule-app:session")).toBeNull();
  }

  it("tidies up the browser and the server", async () => {
    const { account, held, shown, removals } = signedIn();
    render(<App />);
    await signOut();
    await waitFor(() => expect(shown.close).toHaveBeenCalled());
    expect(held.unsubscribe).toHaveBeenCalledTimes(1);
    expect(removals()).toHaveLength(1);
    const init = removals()[0]![1] as RequestInit;
    expect(init).toMatchObject({ method: "DELETE", keepalive: true });
    expect(init.headers).toMatchObject({ authorization: `Bearer ${account.token}` });
    expect(JSON.parse(init.body as string)).toEqual({ endpoint });
  });

  it.each([
    ["refuses", async () => ({ ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) })],
    ["can't be reached", async () => Promise.reject(new TypeError("Failed to fetch"))],
    ["never answers", () => new Promise<never>(() => {})],
  ])("tidies up the browser when the server %s", async (_what, answer) => {
    const { held, shown } = signedIn(undefined, answer);
    render(<App />);
    await signOut();
    await waitFor(() => expect(held.unsubscribe).toHaveBeenCalled());
    await waitFor(() => expect(shown.close).toHaveBeenCalled());
  });

  it("tidies up the server when the browser can't", async () => {
    const { removals } = signedIn(async () => Promise.reject(new Error("no push service")));
    render(<App />);
    await signOut();
    await waitFor(() => expect(removals()).toHaveLength(1));
  });

  it("tidies up from the notice shown when part of the page fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { held, removals } = signedIn();
    vi.spyOn(scheduleModule, "Schedule").mockImplementation(() => {
      throw new Error("test");
    });
    render(<App />);
    await userEvent.setup().click(within(await screen.findByRole("alert")).getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
    await waitFor(() => expect(held.unsubscribe).toHaveBeenCalled());
    expect(removals()).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it("tidies up when the app opens with nobody signed in", async () => {
    const { held, removals } = signedIn();
    localStorage.clear();
    render(<App />);
    await waitFor(() => expect(held.unsubscribe).toHaveBeenCalled());
    expect(removals()).toEqual([]);
  });

  it("leaves everything as it is while someone is signed in", async () => {
    const { held } = signedIn();
    render(<App />);
    expect(await screen.findByRole("button", { name: /turn off notifications/i })).toBeInTheDocument();
    expect(held.unsubscribe).not.toHaveBeenCalled();
  });

  it("is finished before the next person's choice is read or made", async () => {
    let finish = () => {};
    const { account, push } = signedIn(() => new Promise((resolve) => (finish = () => resolve(true))));
    render(<App />);
    await signOut();
    const read = getExistingSubscription();
    const made = enablePushNotifications({ ...account, userId: "u2" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(push.subscribeMock).not.toHaveBeenCalled();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ publicKey: "qUFT" }) }))
    );
    finish();
    expect(await read).toBeNull();
    await made;
    expect(push.subscribeMock).toHaveBeenCalled();
  });
});
