import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, localInput, register, tabTo, timelineItem, username } from "./helpers.js";

const DAY = 24 * 60;

async function start(page: Page, name: string) {
  const user = username(name);
  await register(page, user, "Added E2E");
  await expectSignedIn(page, user);
}

const form = (page: Page) => page.getByRole("form", { name: "New event" });

async function add(page: Page, title: string, minutes: number) {
  await form(page).getByLabel("Event title").fill(title);
  await form(page).getByLabel("Start time").fill(localInput(minutes));
  await form(page).getByRole("button", { name: "Add event" }).press("Enter");
  await expect(form(page).getByLabel("Event title")).toHaveValue("");
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("an item added off screen is confirmed, and shown by keyboard", async ({ page }) => {
    await start(page, "ines");
    const note = form(page).getByRole("status").last();
    await add(page, "Lunch", 1);
    await expect(timelineItem(page, "Lunch")).toBeVisible();
    await expect(note).toHaveText("");
    const height = (await form(page).boundingBox())!.height;

    const title = "Send Sam a birthday card";
    await add(page, title, 3 * DAY);
    await expect(note).toHaveText(/^Added for \w{3}/);
    await expect(note).toBeInViewport({ ratio: 1 });
    // Neither the form, the focus nor the timeline moves.
    expect((await form(page).boundingBox())!.height).toBe(height);
    await expect(page.getByRole("button", { name: "Add event" })).toBeFocused();
    await expect(timelineItem(page, "Lunch")).toBeVisible();
    await expect(timelineItem(page, title)).toHaveCount(0);
    await expectAccessible(page, "the note about an added item");

    await tabTo(page, "Show", 1);
    await page.keyboard.press("Enter");
    await expect(timelineItem(page, title)).toBeFocused();
    await expect(timelineItem(page, title)).toBeInViewport();
    await expect(note).toHaveText("");
    // Focusing a long name mustn't scroll the view along time.
    expect(await page.locator(".timeline-viewport").evaluate((el) => el.scrollLeft)).toBe(0);
  });

  test("the note is brought on screen when adding from the title field", async ({ page }) => {
    await start(page, "petra");
    await add(page, "Lunch", 1);
    await form(page).getByLabel("Start time").fill(localInput(3 * DAY));
    const title = form(page).getByLabel("Event title");
    await title.fill("Birthday card");
    // As far up as the title field allows, so the note starts below.
    await page.evaluate(() => window.scrollTo(0, 0));
    await title.press("Enter");
    await expect(form(page).getByRole("status").last()).toHaveText(/^Added for /);
    await expect(form(page).getByRole("status").last()).toBeInViewport({ ratio: 1 });
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport({ ratio: 1 });
  });
});

test("Show works in every layout", async ({ page }) => {
  await start(page, "otis");
  // The first event replaces the empty timeline, layout panel included.
  await add(page, "Lunch", 1);
  await expect(timelineItem(page, "Lunch")).toBeVisible();
  await page.getByRole("button", { name: "Layout options" }).click();
  for (const layout of ["horizontal:forward", "horizontal:reverse", "vertical:forward", "vertical:reverse"]) {
    await page.locator(".timeline-controls-panel select").first().selectOption(layout);
    await page.getByRole("button", { name: "Now", exact: true }).click();
    await add(page, layout, 3 * DAY);
    await form(page).getByRole("button", { name: "Show" }).click();
    await expect(timelineItem(page, layout)).toBeFocused();
    await expect(timelineItem(page, layout)).toBeInViewport();
  }
});
