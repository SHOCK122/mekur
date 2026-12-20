import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { generateKeyPair, generateSymmetricKey } from "@schedule-app/crypto";
import { AuthForm } from "../src/components/AuthForm.js";

// Real scrypt takes ~2s per derivation; the form doesn't care how keys are made.
vi.mock("@schedule-app/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@schedule-app/crypto")>();
  return {
    ...actual,
    deriveAuthAndEncryptionKeys: async () => ({
      authKey: "YXV0aA==",
      salt: "c2FsdA==",
      encryptionKey: generateSymmetricKey(),
      identityKeyPair: generateKeyPair(),
    }),
  };
});

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Stubs fetch: GET /registration answers with `mode`; POST /users
 * answers with `register` (default: success). */
function stubServer(mode: string, register?: (body: any) => Response) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/registration") return json(200, { mode });
    if (url === "/api/users" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return register
        ? register(body)
        : json(201, { user: { id: "u1", username: body.username }, token: "tok" });
    }
    return json(404, { error: "Not found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function registerCalls(fetchMock: ReturnType<typeof stubServer>) {
  return fetchMock.mock.calls
    .filter(([url, init]) => url === "/api/users" && init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init!.body)));
}

async function openRegister() {
  const user = userEvent.setup();
  const onAuthenticated = vi.fn();
  render(<AuthForm onAuthenticated={onAuthenticated} />);
  await user.click(screen.getByRole("button", { name: /need an account/i }));
  return { user, onAuthenticated };
}

async function fillIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/username/i), "ada");
  await user.type(screen.getByLabelText(/display name/i), "Ada");
  await user.type(screen.getByLabelText(/password/i), "correct horse");
}

describe("AuthForm registration modes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("open: no invite-code field, registers as before", async () => {
    const fetchMock = stubServer("open");
    const { user, onAuthenticated } = await openRegister();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/registration", expect.anything()));
    expect(screen.queryByLabelText(/invite code/i)).not.toBeInTheDocument();

    await fillIn(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalled());
    expect(registerCalls(fetchMock)[0]).not.toHaveProperty("inviteCode");
  });

  it("invite: shows a required, labelled invite-code field and sends the code", async () => {
    const fetchMock = stubServer("invite");
    const { user, onAuthenticated } = await openRegister();
    const field = await screen.findByLabelText(/invite code/i);
    expect(field).toBeRequired();
    expect(field).toHaveAccessibleDescription(/whoever runs this server/i);

    await fillIn(user);
    await user.type(field, "ABCD-EFGH-JKMN-PQRS-TVWX");
    await user.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalled());
    expect(registerCalls(fetchMock)[0].inviteCode).toBe("ABCD-EFGH-JKMN-PQRS-TVWX");
  });

  it("invite: a rejected code is announced", async () => {
    stubServer("invite", () => json(403, { error: "That invite code isn't valid" }));
    const { user, onAuthenticated } = await openRegister();
    await fillIn(user);
    await user.type(await screen.findByLabelText(/invite code/i), "nope");
    await user.click(screen.getByRole("button", { name: /create account/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That invite code isn't valid");
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  it("closed: says so up front in a live region, with no form to fill in", async () => {
    const fetchMock = stubServer("closed");
    const { user } = await openRegister();
    const message = await screen.findByText("Sign-ups are closed on this server.");
    expect(message).toHaveAttribute("aria-live", "polite");
    expect(screen.queryByRole("button", { name: /create account/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    expect(registerCalls(fetchMock)).toHaveLength(0);

    // Signing in still works from here.
    await user.click(screen.getByRole("button", { name: /already have an account/i }));
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
  });

  it("if the mode can't be fetched, the form still works and the server decides", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/api/registration"
          ? Promise.reject(new TypeError("offline"))
          : json(201, { user: { id: "u1", username: "ada" }, token: "tok" })
      )
    );
    const { user, onAuthenticated } = await openRegister();
    await fillIn(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalled());
  });
});
