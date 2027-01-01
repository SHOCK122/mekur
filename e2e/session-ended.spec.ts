import { expect, test } from "@playwright/test";
import {
  PASSWORD,
  expectAccessible,
  expectSignedIn,
  register,
  timelineItem,
  username,
} from "./helpers.js";

test("an ended session says so, and signing in again brings the events back", async ({ page }) => {
  const user = username("omar");
  await register(page, user, "Omar Test");
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill("Lunch");
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Lunch")).toBeVisible();

  // The keyring is saved once more, with the day this account began.
  await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.endsWith(":carry")));

  // A token the server refuses, as it does one that is 30 days old.
  await page.evaluate(() => {
    const key = "schedule-app:session";
    const session = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...session, token: `${session.token.slice(0, -5)}AAAAA` }));
  });
  const refused = page.waitForResponse((r) => r.url().endsWith("/api/keyring"));
  await page.reload();
  expect((await refused).status()).toBe(401);

  await expect(page.getByText("Your session has ended.")).toBeVisible();
  await expect(page.getByText(/You.re offline/)).toHaveCount(0);
  await expect(timelineItem(page, "Lunch")).toBeVisible();
  await expectAccessible(page, "the schedule after the session ended");

  // By keyboard: the password is all that is left to type.
  await page.getByRole("button", { name: "Sign in again" }).press("Enter");
  await expect(page.getByLabel("Username")).toHaveValue(user);
  await expect(page.getByLabel("Password")).toBeFocused();
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press("Enter");
  await expectSignedIn(page, user);
  await expect(timelineItem(page, "Lunch")).toBeVisible();
  await expect(page.getByText("Your session has ended.")).toHaveCount(0);
});
