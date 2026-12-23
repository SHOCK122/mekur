import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, timelineItem, username } from "./helpers.js";

// Regressions for #87: Share, and Delete on a repeating event, opened below
// the "New event" form, off screen, and left focus on <body>.

async function addAndOpen(page: Page, user: string, title: string, repeat: boolean) {
  await register(page, user, "Dialog E2E");
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill(title);
  if (repeat) await page.getByRole("button", { name: /Repeat/ }).click();
  await page.getByRole("button", { name: "Add event" }).click();
  await timelineItem(page, title).click();
  return page.getByRole("dialog", { name: `Edit ${title}` });
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test.describe(`at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("Share opens in view with focus in it, and Escape returns to the event", async ({ page }) => {
      const panel = await addAndOpen(page, username(`vera${viewport.width}`), "Dinner", false);
      await panel.getByRole("button", { name: "Share" }).click();

      const share = page.getByRole("region", { name: "Share Dinner" });
      await expect(share).toBeInViewport({ ratio: 1 });
      await expect(share.getByLabel("Username or one-time code")).toBeFocused();
      await expectAccessible(page, "the share dialog");

      // The page behind can't be reached. Chromium's Tab cycle passes
      // through the browser's own controls, when <body> is active.
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press("Tab");
        const outside = await page.evaluate(() => {
          const el = document.activeElement;
          return el && el !== document.body && !el.closest("dialog") ? el.outerHTML : null;
        });
        expect(outside).toBeNull();
      }

      await page.keyboard.press("Escape");
      await expect(share).toHaveCount(0);
      await expect(timelineItem(page, "Dinner")).toBeFocused();
    });

    test("Delete on a repeating event asks in view, with focus on Cancel", async ({ page }) => {
      const panel = await addAndOpen(page, username(`walt${viewport.width}`), "Gym", true);
      await panel.getByRole("button", { name: "Delete" }).click();

      const question = page.getByRole("dialog", { name: "Delete recurring event" });
      await expect(question).toBeInViewport({ ratio: 1 });
      await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
      await expectAccessible(page, "the delete question");

      await page.keyboard.press("Escape");
      await expect(question).toHaveCount(0);
      await expect(timelineItem(page, "Gym")).toBeFocused();
    });
  });
}
