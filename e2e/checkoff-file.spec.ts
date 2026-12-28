import { expect, test, type Page } from "@playwright/test";
import { expectSignedIn, register, username } from "./helpers.js";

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
