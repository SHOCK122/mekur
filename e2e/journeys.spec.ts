import { expect, test, type Browser, type BrowserContext } from "@playwright/test";
import {
  createInviteCode,
  expectAccessible,
  expectSignedIn,
  localInput,
  register,
  signIn,
  tabTo,
  timelineItem,
  username,
} from "./helpers.js";

// The journeys build on each other (users from the first are used later),
// so they run in order and stop at the first failure.
test.describe.configure({ mode: "serial" });

const ada = { user: username("ada"), name: "Ada E2E" };
const bob = { user: username("bob"), name: "Bob E2E" };
// Signed-in browser state (localStorage holds the session and keys), so
// later journeys skip re-deriving keys and stay under the auth rate limit.
let adaState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let bobState: typeof adaState;

async function as(browser: Browser, state: typeof adaState) {
  const context = await browser.newContext({ storageState: state });
  return { context, page: await context.newPage() };
}

test("register two users and sign in", async ({ browser }) => {
  for (const person of [ada, bob]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/");
    await expectAccessible(page, "the sign-in screen");
    await register(page, person.user, person.name);
    await expectSignedIn(page, person.user);
    await expectAccessible(page, "the empty schedule");
    if (person === ada) adaState = await context.storageState();
    else bobState = await context.storageState();
    await context.close();
  }

  // Sign out and back in with the password.
  const { context, page } = await as(browser, adaState);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await signIn(page, ada.user);
  adaState = await context.storageState();
  await context.close();
});

test("create an event, a moment and a continuous item", async ({ browser }) => {
  const { context, page } = await as(browser, adaState);
  await page.goto("/");
  const form = page.getByRole("form", { name: "New event" });

  await form.getByLabel("Event title").fill("Team meeting");
  await form.getByLabel("End time (optional)").fill(localInput(60));
  await form.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Team meeting")).toBeVisible();

  await form.getByLabel("Event title").fill("Bedtime");
  await form.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Bedtime")).toHaveAccessibleDescription(/Moment, no end\./);

  await form.getByLabel("Event title").fill("Reading");
  await form.getByLabel("Continuous").check();
  await form.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Reading")).toHaveAccessibleDescription(/Continuous, no end\./);

  await expectAccessible(page, "the schedule with events");

  await timelineItem(page, "Team meeting").click();
  await expect(page.getByRole("dialog", { name: "Edit Team meeting" })).toBeVisible();
  await expectAccessible(page, "the edit panel");
  await context.close();
});

test("share an event and the other user sees it", async ({ browser }) => {
  const sender = await as(browser, adaState);
  await sender.page.goto("/");
  const form = sender.page.getByRole("form", { name: "New event" });
  await form.getByLabel("Event title").fill("Shared dinner");
  await form.getByLabel("End time (optional)").fill(localInput(90));
  await form.getByRole("button", { name: "Add event" }).click();

  await timelineItem(sender.page, "Shared dinner").click();
  await sender.page.getByRole("dialog", { name: "Edit Shared dinner" }).getByRole("button", { name: "Share" }).click();
  const share = sender.page.getByRole("dialog", { name: "Share Shared dinner" });
  await expectAccessible(sender.page, "the share panel");
  await share.getByLabel("Username or one-time code").fill(bob.user);
  await share.getByRole("button", { name: "Send invitation" }).click();
  await expect(share.getByRole("status")).toHaveText(`Invitation sent to ${bob.name}.`);
  await sender.page.reload();
  await form.getByLabel("Event title").fill("Learn to cook");
  await form.getByRole("checkbox", { name: /^No time/ }).check();
  await form.getByRole("button", { name: "Add goal" }).click();
  await sender.page.getByRole("button", { name: "Learn to cook", exact: true }).click();
  await sender.page.getByRole("dialog", { name: "Edit Learn to cook" }).getByRole("button", { name: "Share" }).click();
  const second = sender.page.getByRole("dialog", { name: "Share Learn to cook" });
  await second.getByLabel("Username or one-time code").fill(bob.user);
  await second.getByRole("button", { name: "Send invitation" }).click();
  await expect(second.getByRole("status")).toHaveText(`Invitation sent to ${bob.name}.`);
  await sender.context.close();

  const recipient = await as(browser, bobState);
  await recipient.page.goto("/");
  const invitations = recipient.page.getByRole("region", { name: "Invitations" });
  // Invites carry the sender's username: the session doesn't keep the
  // display name (apps/web/src/lib/social.ts).
  // Says what each is, as two look the same otherwise.
  await expect(invitations.getByRole("listitem")).toHaveCount(2);
  await expect(invitations.getByText(new RegExp(`^${ada.user} invited you to “Shared dinner”, .*\\d`))).toBeVisible();
  await expect(invitations.getByText(`${ada.user} invited you to “Learn to cook”`)).toBeVisible();
  for (const [width, text] of [[390, 100], [320, 100], [320, 200]] as const) {
    await recipient.page.setViewportSize({ width, height: 844 });
    await recipient.page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    const cut = await invitations.evaluate((e) => [e, ...Array.from(e.querySelectorAll("*"))].filter((x) => x.clientWidth > 0 && x.scrollWidth > x.clientWidth + 1).length);
    expect(cut, `cut off at ${width}px with ${text}% text`).toBe(0);
    if (process.env.PICTURES) await invitations.screenshot({ path: `${process.env.PICTURES}/invitations-${width}-${text}.png` });
  }
  await recipient.page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  await recipient.page.setViewportSize({ width: 1280, height: 720 });
  await expectAccessible(recipient.page, "the invitations list");
  await invitations.getByRole("button", { name: "Accept Shared dinner" }).click();
  await expect(timelineItem(recipient.page, "Shared dinner")).toBeVisible();
  // Bob was given view access only.
  await timelineItem(recipient.page, "Shared dinner").click();
  await expect(recipient.page.getByRole("dialog", { name: "View Shared dinner" })).toBeVisible();
  await recipient.context.close();
});

test("create an event using only the keyboard", async ({ browser }) => {
  const { context, page } = await as(browser, adaState);
  await page.goto("/");
  await tabTo(page, "Event title");
  await page.keyboard.type("Keyboard walk");
  // Enter in a text field submits the form.
  await page.keyboard.press("Enter");
  const item = timelineItem(page, "Keyboard walk");
  await expect(item).toBeVisible();
  // Open it from the keyboard too.
  await tabTo(page, "Keyboard walk");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Edit Keyboard walk" })).toBeVisible();
  await context.close();
});

test("in invite mode, registration needs a valid code", async ({ page }) => {
  // The web dev server proxies to the open-mode API; send this page's API
  // calls to the invite-mode instance on :3101 instead.
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const target = `http://127.0.0.1:3101${url.pathname.replace(/^\/api/, "")}${url.search}`;
    await route.fulfill({ response: await route.fetch({ url: target }) });
  });
  const carol = username("carol");

  await page.goto("/");
  await page.getByRole("button", { name: "Need an account? Register" }).click();
  const codeField = page.getByLabel("Invite code");
  await expect(codeField).toBeVisible();
  await expect(codeField).toHaveAttribute("required", "");
  await expectAccessible(page, "the invite-mode registration form");

  await page.getByLabel("Username").fill(carol);
  await page.getByLabel("Display name").fill("Carol E2E");
  await page.getByLabel("Password").fill("correct-horse-battery");
  await codeField.fill("NOT-A-REAL-CODE");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("alert")).toHaveText("That invite code isn't valid", { timeout: 30_000 });

  await codeField.fill(await createInviteCode());
  await page.getByRole("button", { name: "Create account" }).click();
  await expectSignedIn(page, carol);
  // Requests may still be under way, and forwarding one after the test has
  // ended fails it.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
