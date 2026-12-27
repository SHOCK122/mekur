import { expect, test } from "@playwright/test";
import { expectSignedIn, register, timelineItem, username } from "./helpers.js";

test("signing out removes the decrypted events from the device", async ({ page }) => {
  const user = username("nora");
  await register(page, user, "Nora Test");
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill("Private appointment");
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Private appointment")).toBeVisible();
  const stored = () => page.evaluate(() => JSON.stringify(localStorage));
  // While signed in they are there, to be read offline.
  await expect.poll(stored).toContain("Private appointment");

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(await stored()).not.toContain("Private appointment");
});
