import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, timelineItem, username } from "./helpers.js";

// Regressions for #88: closing the edit panel left focus on <body>, Tab left
// the panel while it was open, and buttons lost focus while they worked.

async function start(page: Page, name: string) {
  const user = username(name);
  await register(page, user, "Focus E2E");
  await expectSignedIn(page, user);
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

test("deleting an event moves focus to the timeline", async ({ page }) => {
  await start(page, "yara");
  const panel = await addAndOpen(page, "Lunch");
  await panel.getByRole("button", { name: "Delete" }).press("Enter");
  await expect(timelineItem(page, "Lunch")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Timeline events" })).toBeFocused();
});

test("buttons keep focus while they work", async ({ page }) => {
  await start(page, "zoe");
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
