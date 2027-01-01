import { expect, test } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, tabTo, timelineItem, username } from "./helpers.js";

test("one item at two times a day, made with the keyboard, with one evening skipped", async ({ page }) => {
  await page.clock.setSystemTime(new Date(2027, 0, 6, 7));
  const user = username("tia");
  await register(page, user, "Tia Test");
  await expectSignedIn(page, user);

  await page.getByLabel("Event title").fill("Brush teeth");
  await page.getByLabel("Start time").fill("2027-01-06T07:30:00");
  await page.getByRole("button", { name: /Repeat/ }).focus();
  await page.keyboard.press("Enter");
  await tabTo(page, "Add a time");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Extra time 1", { exact: true })).toBeFocused();
  await page.keyboard.type("0730AM");
  const form = page.getByRole("form", { name: "New event" });
  await expect(form.getByText(/^It already starts at 7:30\sAM/)).toBeVisible();
  await expectAccessible(page, "a time that is there already");
  // Back from AM/PM to the hour.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("0915PM");
  await expect(page.getByLabel("Extra time 1", { exact: true })).toHaveValue("21:15");
  await expect(form.getByText(/It already starts/)).toHaveCount(0);
  await tabTo(page, "Add event");
  await page.keyboard.press("Enter");
  await expect(timelineItem(page, "Brush teeth")).toBeVisible();

  // Opens the app at another time: the timeline starts at the present.
  const on = async (day: number, hour: number) => {
    await page.clock.setSystemTime(new Date(2027, 0, day, hour));
    await page.reload();
    await expectSignedIn(page, user);
  };
  const panel = page.getByRole("dialog", { name: "Edit Brush teeth" });
  // Skip the evening of the 7th.
  await on(7, 20);
  await timelineItem(page, "Brush teeth").click();
  await expectAccessible(page, "the edit panel with an extra time");
  await panel.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Skip this one" }).click();

  await timelineItem(page, "Brush teeth").click();
  const skipped = panel.getByRole("region", { name: "Skipped occurrences" }).getByRole("listitem");
  await expect(skipped).toHaveCount(1);
  await expect(skipped).toContainText(/Jan 7, 2027, 9:15\sPM/);

  // Later in the evening, the skip stays with that evening.
  await panel.getByLabel("Extra time 1", { exact: true }).fill("21:45");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel).toHaveCount(0);
  // At noon the whole day is in view: only its morning is there.
  await on(7, 12);
  await timelineItem(page, "Brush teeth").click();
  await expect(panel.getByRole("radio", { name: /^Only this one \(Jan 7, 2027, 7:30\sAM\)$/ })).toBeVisible();
  await expect(skipped).toHaveCount(1);
  await expect(skipped).toContainText(/Jan 7, 2027, 9:45\sPM/);
});
