import { expect, test } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, timelineItem, username } from "./helpers.js";

test("what is typed while an item is being saved stays", async ({ page }) => {
  const user = username("typeahead");
  await register(page, user, "Type Ahead");
  await expectSignedIn(page, user);
  // A slow connection.
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "GET") await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });

  const form = page.getByRole("form", { name: "New event" });
  const title = form.getByLabel("Event title");
  await title.fill("Breakfast");
  await title.press("Enter");
  await expect(form.getByRole("button", { name: "Adding…" })).toBeVisible();
  await title.fill("Lunch with Sam");
  await expect(form.getByRole("button", { name: "Add event" })).toBeVisible();
  await expect(title).toHaveValue("Lunch with Sam");
  await expect(timelineItem(page, "Breakfast")).toBeVisible();

  // The same in the dialog from the timeline, which stays open for it.
  await page.getByRole("button", { name: "New event" }).click();
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Event title").press("Enter");
  await expect(dialog.getByRole("button", { name: "Adding…" })).toBeVisible();
  await dialog.getByLabel("Event title").fill("Tea");
  await expect(dialog.getByText("“Lunch with Sam” added. What you typed since is still here.")).toBeVisible();
  await expect(dialog.getByLabel("Event title")).toHaveValue("Tea");
  await expectAccessible(page, "the dialog with what was typed since");
  await dialog.getByLabel("Event title").press("Enter");
  await expect(dialog).toBeHidden();
  await expect(timelineItem(page, "Tea")).toBeVisible();
});
