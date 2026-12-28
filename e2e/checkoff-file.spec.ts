import { expect, test, type Page } from "@playwright/test";
import { PASSWORD, expectAccessible, expectSignedIn, register, username } from "./helpers.js";

// Nothing in the app uses the check-off file yet, so this calls it directly.
// It is here for what the web tests only imitate: the server's answers, the
// browser's locks, and storage that two tabs share.

type Sync = typeof import("../apps/web/src/lib/stateFileSync.js");
type State = typeof import("../apps/web/src/lib/stateFile.js");
declare global {
  interface Window {
    checkoffs: { sync: Sync; state: State; session: Parameters<Sync["syncCheckoffs"]>[0] };
  }
}

async function load(page: Page) {
  await page.evaluate(async () => {
    const from = "/src/lib/";
    window.checkoffs = {
      sync: await import(`${from}stateFileSync.ts`),
      state: await import(`${from}stateFile.ts`),
      session: (await import(`${from}session.ts`)).loadSession(),
    };
  });
}
/** Checks these off, saving after each without waiting for it. */
const check = (page: Page, items: string[]) =>
  page.evaluate(async (items) => {
    const { sync, session } = window.checkoffs;
    const saves = items.map((item) => {
      sync.addChange(session, sync.knownCheckoffs(session), { item, state: "done" });
      return sync.syncCheckoffs(session);
    });
    await Promise.all(saves);
  }, items);
const done = (page: Page, items: string[]) =>
  page.evaluate(async (items) => {
    const { sync, state, session } = window.checkoffs;
    const { file } = await sync.syncCheckoffs(session);
    return items.filter((item) => state.stateIn(file, item) === "done");
  }, items);

test("check-offs from two tabs and another device at once are all saved", async ({ page, browser }) => {
  const user = username("cleo");
  await register(page, user, "Cleo Test");
  await expectSignedIn(page, user);
  const tab = await page.context().newPage();
  const other = await (await browser.newContext({ storageState: await page.context().storageState() })).newPage();
  for (const p of [tab, other]) {
    await p.goto("/");
    await expectSignedIn(p, user);
  }
  for (const p of [page, tab, other]) await load(p);

  const items = (name: string) => Array.from({ length: 4 }, (_, i) => `${name}${i}`);
  await Promise.all([check(page, items("a")), check(tab, items("b")), check(other, items("c"))]);
  const all = [...items("a"), ...items("b"), ...items("c")];
  for (const p of [page, tab, other]) expect(await done(p, all)).toEqual(all);
  expect(await page.evaluate(() => window.checkoffs.sync.waitingChanges(window.checkoffs.session))).toEqual([]);

  // The file isn't shown as an event.
  await page.reload();
  await expectSignedIn(page, user);
  await expect(page.getByText("Loading…")).toHaveCount(0);
  await expect(page.getByText(/untitled|can't be (read|shown)/i)).toHaveCount(0);
});

test("signing out while a check-off can't be saved asks what to do, and keeps it", async ({ page }) => {
  const user = username("cora");
  await register(page, user, "Cora Test");
  await expectSignedIn(page, user);
  await load(page);
  await page.setViewportSize({ width: 390, height: 700 });
  await page.addStyleTag({ content: "html { font-size: 200% }" });

  // The server can't be reached.
  await page.route("**/api/events**", (route) => route.abort());
  await page.evaluate(() => {
    const { sync, session } = window.checkoffs;
    sync.addChange(session, sync.knownCheckoffs(session), { item: "secret-item", state: "done" });
  });
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await signOut.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Sign out" });
  await expect(dialog.getByRole("status")).toContainText("1 change to your check-offs couldn’t be saved yet");
  await expect(dialog.getByRole("button", { name: "Stay signed in" })).toBeFocused();
  await expectAccessible(page, "the sign-out dialog");
  for (const forcedColors of ["none", "active"] as const) {
    await page.emulateMedia({ forcedColors });
    for (const button of await dialog.getByRole("button").all()) {
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 1 });
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    }
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/sign-out-${forcedColors}.png` });
  }
  await page.emulateMedia({ forcedColors: null });

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(signOut).toBeFocused();
  await signOut.press("Enter");
  await dialog.getByRole("button", { name: "Sign out and keep it" }).press("Enter");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("secret-item");

  await page.unroute("**/api/events**");
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expectSignedIn(page, user);
  await load(page);
  await expect
    .poll(() => page.evaluate(() => window.checkoffs.sync.waitingChanges(window.checkoffs.session).length))
    .toBe(0);
  expect(await done(page, ["secret-item"])).toEqual(["secret-item"]);
});
