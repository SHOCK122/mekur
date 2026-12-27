import { expect, test } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, timelineItem, username } from "./helpers.js";

test.use({ viewport: { width: 390, height: 844 } });

test("an event that can't be displayed can be removed", async ({ page }) => {
  const user = username("una");
  await page.goto("/");
  await register(page, user, "Ada");
  await expectSignedIn(page, user);
  for (const title of ["Dinner", "Walk"]) {
    await page.getByLabel("Event title").fill(title);
    await page.getByRole("button", { name: "Add event" }).click();
    await expect(timelineItem(page, title)).toBeVisible();
  }

  // The first event arrives with content its key doesn't open.
  await page.route("**/api/events/batch-read", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.events.length === 2) body.events[0].envelope.nonce = body.events[1].envelope.nonce;
    await route.fulfill({ response, json: body });
  });
  await page.reload();

  const section = page.getByRole("region", { name: /1 event can’t be displayed/ });
  await expect(section).toBeVisible();
  await expect(page.locator(".event-modal")).toHaveCount(1);
  await expectAccessible(page, "the list of events that can't be displayed");
  await section.getByRole("button", { name: /^Remove/ }).click();
  const dialog = page.getByRole("dialog", { name: "Remove event" });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expectAccessible(page, "the question before removing");
  await page.keyboard.press("Escape");
  await expect(section.getByRole("button", { name: /^Remove/ })).toBeFocused();

  await section.getByRole("button", { name: /^Remove/ }).click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(section).toHaveCount(0);
  await expect(page.locator(".timeline-viewport")).toBeFocused();
});

test("when part of the page fails, the rest stays and signing out works", async ({ page }) => {
  const user = username("uma");
  await page.goto("/");
  await register(page, user, "Bob");
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill("Dinner");
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Dinner")).toBeVisible();

  await page.route("**/api/events/batch-read", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.events[0].envelope.nonce = "AAAA";
    body.events[0].updatedAt = "not a date";
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Your schedule couldn’t be shown");
  await expect(page.getByRole("button", { name: "Invite code" })).toBeVisible();
  await expectAccessible(page, "the page with one part failing");
  await alert.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: /^sign in/i })).toBeVisible();
});
