import { expect, test, type Browser, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, timelineItem, username } from "./helpers.js";

// Regressions for #88: closing the edit panel left focus on <body>, Tab left
// the panel while it was open, and buttons lost focus while they worked.

async function start(page: Page, name: string) {
  const user = username(name);
  await register(page, user, "Focus E2E");
  await expectSignedIn(page, user);
}

/** Someone signed in to a browser of their own. */
async function person(browser: Browser, name: string) {
  const page = await (await browser.newContext()).newPage();
  await start(page, name);
  return { page, user: username(name) };
}

async function addAndOpen(page: Page, title: string) {
  await page.getByLabel("Event title").fill(title);
  await page.keyboard.press("Enter");
  await timelineItem(page, title).focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: `Edit ${title}` });
  await expect(panel.getByLabel("Title", { exact: true })).toBeFocused();
  return panel;
}

test("focus stays in the edit panel, and returns to the event when it closes", async ({ page }) => {
  await start(page, "xena");
  const panel = await addAndOpen(page, "Lunch");
  await expectAccessible(page, "the edit panel");

  // Both ways round, well past the last control. Chromium's Tab cycle
  // passes through the browser's own controls, when <body> is active.
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press(key);
      const outside = await page.evaluate(() => {
        const el = document.activeElement;
        return el && el !== document.body && !el.closest('[role="dialog"], dialog') ? el.outerHTML : null;
      });
      expect(outside).toBeNull();
    }
  }

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(timelineItem(page, "Lunch")).toBeFocused();

  // Saving returns there too, under the new title.
  await page.keyboard.press("Enter");
  await panel.getByLabel("Title", { exact: true }).fill("Late lunch");
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(timelineItem(page, "Late lunch")).toBeFocused();

  // So does clicking beside the panel.
  await page.keyboard.press("Enter");
  const renamed = page.getByRole("dialog", { name: "Edit Late lunch" });
  await expect(renamed).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(renamed).toHaveCount(0);
  await expect(timelineItem(page, "Late lunch")).toBeFocused();
});

test("selecting text past the panel's edge doesn't close it", async ({ page }) => {
  await start(page, "vera");
  const panel = await addAndOpen(page, "Lunch");
  const title = panel.getByLabel("Title", { exact: true });
  await title.fill("Late lunch");
  const box = (await title.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(5, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  // Longer than the closing animation, so a panel on its way out is gone.
  await page.waitForTimeout(500);
  await expect(panel).toBeVisible();
  await expect(title).toHaveValue("Late lunch");
});

test("focus moves into a view-only panel, and stays in place on an invitation", async ({ browser }) => {
  const olga = await person(browser, "olga");
  const gwen = await person(browser, "gwen");
  await addAndOpen(olga.page, "Dinner");
  await olga.page.getByRole("button", { name: "Share" }).click();
  await olga.page.getByLabel("Username or one-time code").fill(gwen.user);
  await olga.page.getByRole("button", { name: "Send invitation" }).click();
  await expect(olga.page.getByText("Invitation sent to")).toBeVisible();

  const { page } = gwen;
  await page.reload();
  await page.getByRole("button", { name: "Add connection" }).press("Enter");
  const status = page.locator(".app-header").getByRole("status");
  await expect(status).toHaveText(`${olga.user} added to your connections.`);
  await expect(status).toBeFocused();
  await expectAccessible(page, "a confirmed connection");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Accept" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status).toHaveText("Event added to your schedule.");
  await expect(status).toBeFocused();

  await timelineItem(page, "Dinner").focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "View Dinner" });
  await expect(panel.getByRole("checkbox", { name: "work" })).toBeFocused();
  await olga.page.context().close();
  await page.context().close();
});

test("deleting an event moves focus to the timeline", async ({ page }) => {
  await start(page, "yara");
  const panel = await addAndOpen(page, "Lunch");
  await panel.getByRole("button", { name: "Delete" }).press("Enter");
  await expect(timelineItem(page, "Lunch")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Timeline events" })).toBeFocused();
});

test("buttons keep focus while they work", async ({ page }) => {
  await start(page, "zara");
  await page.getByLabel("Event title").fill("Lunch");
  const add = page.getByRole("button", { name: "Add event" });
  await add.press("Enter");
  await expect(timelineItem(page, "Lunch")).toBeVisible();
  await expect(add).toBeFocused();

  await timelineItem(page, "Lunch").click();
  await page.getByRole("dialog", { name: "Edit Lunch" }).getByRole("button", { name: "Share" }).click();
  const share = page.getByRole("dialog", { name: "Share Lunch" });
  const create = share.getByRole("button", { name: "Create a shareable event code" });
  await create.press("Enter");
  await expect(share.getByText("Treat this like a password.")).toBeVisible();
  await expect(create).toBeFocused();

  await share.getByLabel("Username or one-time code").fill("nobody_by_this_name");
  const send = share.getByRole("button", { name: "Send invitation" });
  await send.press("Enter");
  await expect(share.getByRole("alert")).toBeVisible();
  await expect(send).toBeFocused();
});

test.describe("in a short window", () => {
  test.use({ viewport: { width: 390, height: 420 } });

  test("the whole edit panel can be scrolled into view", async ({ page }) => {
    await start(page, "wren");
    const panel = await addAndOpen(page, "Lunch");
    await panel.getByRole("button", { name: "Repeat" }).click();
    for (const control of [panel.getByRole("button", { name: "Delete" }), panel.getByLabel("Title", { exact: true })]) {
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport({ ratio: 1 });
    }
  });
});
