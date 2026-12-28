import { expect, test } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, tabTo, timelineItem, username } from "./helpers.js";

test("a weekday repeat, made with the keyboard, then given other days", async ({ page }) => {
  // Wednesday noon, so that the weekend is within reach.
  await page.clock.setSystemTime(new Date(2027, 0, 6, 12));
  const user = username("wes");
  await register(page, user, "Wes Test");
  await expectSignedIn(page, user);

  await page.getByLabel("Event title").focus();
  await page.keyboard.type("Stand-up");
  await tabTo(page, "Repeat ▸");
  await page.keyboard.press("Enter");
  await tabTo(page, "Repeat unit");
  await page.keyboard.press("w");
  await expect(page.getByLabel("Repeat unit")).toHaveValue("WEEKLY");
  await tabTo(page, "Weekdays");
  await page.keyboard.press("Enter");
  const form = page.getByRole("form", { name: "New event" });
  const days = form.getByRole("group", { name: "Repeat on" });
  await expect(days.getByRole("checkbox", { checked: true })).toHaveCount(5);
  await expectAccessible(page, "the days of a weekly repeat");
  await tabTo(page, "Add event");
  await page.keyboard.press("Enter");
  await expect(timelineItem(page, "Stand-up")).toBeVisible();

  // Opens the app on another day: the timeline starts at the present.
  const on = async (day: number) => {
    await page.clock.setSystemTime(new Date(2027, 0, day, 12));
    await page.reload();
    await expectSignedIn(page, user);
  };
  const other = "Something else";
  await on(9); // Saturday.
  await page.getByLabel("Event title").fill(other);
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, other)).toBeVisible();
  await expect(timelineItem(page, "Stand-up")).toHaveCount(0);

  // Saturdays too, but no longer on Mondays.
  await on(11);
  await timelineItem(page, "Stand-up").click();
  const panel = page.getByRole("dialog", { name: "Edit Stand-up" });
  await panel.getByRole("checkbox", { name: "Monday" }).uncheck();
  await panel.getByRole("checkbox", { name: "Saturday" }).check();
  await expectAccessible(page, "the edit panel with chosen days");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel).toHaveCount(0);
  await expect(timelineItem(page, "Stand-up")).toHaveCount(0);
  await on(16);
  await expect(timelineItem(page, "Stand-up")).toBeVisible();
});
