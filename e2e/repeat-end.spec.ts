import { expect, test } from "@playwright/test";
import { expectSignedIn, localInput, register, timelineItem, username } from "./helpers.js";

const DAY = 24 * 60;

test("a repeat can't end before it starts", async ({ page }) => {
  const user = username("pia");
  await register(page, user, "Pia Test");
  await expectSignedIn(page, user);

  // When adding an event.
  await page.getByLabel("Event title").fill("Water plants");
  await page.getByRole("button", { name: /Repeat/ }).click();
  await page.getByLabel("Repeat until").fill(localInput(-2 * DAY).slice(0, 10));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(page.getByRole("alert")).toContainText("can't end before the event starts");
  await page.getByLabel("Repeat until").fill(localInput(2 * DAY).slice(0, 10));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Water plants")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  // When editing it: an earlier end, then a later start.
  await timelineItem(page, "Water plants").click();
  const panel = page.getByRole("dialog", { name: "Edit Water plants" });
  await panel.getByLabel("Repeat until").fill(localInput(-2 * DAY).slice(0, 10));
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByRole("alert")).toContainText("can't end before the event starts");
  await panel.getByLabel("Repeat until").fill(localInput(2 * DAY).slice(0, 10));
  await panel.getByLabel("Starts").fill(localInput(5 * DAY));
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByRole("alert")).toContainText("can't end before the event starts");
  await panel.getByRole("button", { name: "Cancel" }).click();
  await expect(timelineItem(page, "Water plants")).toBeVisible();
});
