import { expect, test, type Browser, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, username } from "./helpers.js";

async function person(browser: Browser, name: string) {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const user = username(name);
  await register(page, user, name);
  await expectSignedIn(page, user);
  return { page, user };
}

async function invite(page: Page, title: string, to: string) {
  await page.reload();
  const form = page.getByRole("form", { name: "New event" });
  await form.getByLabel("Event title").fill(title);
  await form.getByRole("checkbox", { name: /^No time/ }).check();
  await form.getByRole("button", { name: "Add goal" }).click();
  await page.getByRole("button", { name: title, exact: true }).click();
  await page.getByRole("dialog", { name: `Edit ${title}` }).getByRole("button", { name: "Share" }).click();
  await page.getByLabel("Username or one-time code").fill(to);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("Invitation sent to")).toBeVisible();
}

test("a block can be undone, right away and later", async ({ browser }) => {
  const bea = await person(browser, "bea");
  const cas = await person(browser, "cas");
  await invite(bea.page, "Chess", cas.user);
  await invite(bea.page, "Tennis", cas.user);

  const { page } = cas;
  const invitations = page.getByRole("region", { name: "Invitations" });
  const block = invitations.getByRole("button", { name: `Block ${bea.user}, who sent Chess` });
  const status = page.locator(".header-status").getByRole("status");
  await page.reload();
  await expect(invitations.getByRole("listitem")).toHaveCount(2);

  // It has a border and stands apart, so not by colour alone.
  const [add, box] = [await invitations.getByRole("button", { name: /^Add connection.*Chess/ }).boundingBox(), await block.boundingBox()];
  expect(box!.y > add!.y || box!.x - (add!.x + add!.width) > 16).toBe(true);
  // What it has instead of a filled background, against what is behind it.
  const contrast = await block.evaluate((e) => {
    const light = (colour: string) => {
      const [r, g, b] = colour.match(/[\d.]+/g)!.map((n) => Number(n) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05;
    };
    const pair = [light(getComputedStyle(e).borderTopColor), light(getComputedStyle(e.closest(".invitations")!).backgroundColor)];
    return Math.max(...pair) / Math.min(...pair);
  });
  expect(contrast).toBeGreaterThan(4.5);

  await block.press("Enter");
  await expect(status).toHaveText(`${bea.user} blocked.`);
  await expect(status).toBeFocused();
  await expect(invitations).toHaveCount(0);
  await expectAccessible(page, "a block that can be undone");
  if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/block-undo.png`, clip: { x: 0, y: 0, width: 390, height: 420 } });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(status).toHaveText(`${bea.user} is no longer blocked.`);
  await expect(status).toBeFocused();
  await expect(invitations.getByRole("listitem")).toHaveCount(2);

  await block.press("Enter");
  await expect(status).toHaveText(`${bea.user} blocked.`);
  await page.reload();
  const account = page.getByRole("navigation", { name: "Account" });
  const tops = await account.getByRole("button").evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)));
  expect(new Set(tops).size, "rows of buttons on a phone").toBe(1);
  await page.getByRole("button", { name: "Blocked people" }).press("Enter");
  const list = page.getByRole("region", { name: "Blocked people" });
  for (const [width, text] of [[390, 100], [320, 100], [320, 200]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    const wide = await page.locator(".app-header").evaluate((e) => [e, ...Array.from(e.querySelectorAll("*:not(input)"))].filter((x) => x.clientWidth > 0 && x.scrollWidth > x.clientWidth + 1).length);
    expect(wide, `cut off at ${width}px with ${text}% text`).toBe(0);
    await expectAccessible(page, `the blocked people at ${width}px with ${text}% text`);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/blocked-${width}-${text}.png`, clip: { x: 0, y: 0, width, height: 420 } });
  }
  await list.getByRole("button", { name: `Unblock ${bea.user}` }).press("Enter");
  await expect(list.getByRole("status")).toBeFocused();
  await expect(list).toContainText("Nobody is blocked.");

  await invite(bea.page, "Badminton", cas.user);
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  await page.reload();
  // The two from before the block are gone.
  await expect(invitations.getByText(`${bea.user} invited you to “Badminton”`)).toBeVisible();
  await expect(invitations.getByRole("listitem")).toHaveCount(1);
  if (process.env.PICTURES) await invitations.screenshot({ path: `${process.env.PICTURES}/block-button.png` });
});
