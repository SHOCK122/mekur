import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectFits, expectSignedIn, register, timelineItem, username } from "./helpers.js";

/** Noon, so that nothing here is near midnight. */
async function atNoon(page: Page) {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  await page.clock.install({ time: noon });
}

/** A datetime-local value today, or a number of days later. */
function on(hour: number, minute = 0, days = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(hour)}:${pad(minute)}:00`;
}

async function add(page: Page, title: string, start: string, end?: string) {
  await page.getByLabel("Event title").fill(title);
  await page.getByLabel("Start time").fill(start);
  if (end) await page.getByLabel("End time (optional)").fill(end);
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(page.getByLabel("Event title")).toHaveValue("");
}

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const row = (page: Page, title: string) => list(page).getByRole("button", { name: new RegExp(`^(?!Arrange ).*${title}`) });
const titles = (page: Page) => list(page).locator(".task-list-title").allTextContents();

test("today's list: order, keyboard, details, deleting and midnight", async ({ page }) => {
  await atNoon(page);
  const user = username("today");
  await register(page, user, "Today");
  await expectSignedIn(page, user);
  await expect(list(page)).toContainText("Nothing on today.");
  await expectAccessible(page, "an empty list");

  await add(page, "Swimming", on(18), on(19));
  await add(page, "Pills", on(8, 30));
  await add(page, "Dentist", on(14), on(15));
  await add(page, "Tomorrow", on(9, 0, 1));
  await expect(row(page, "Dentist")).toBeVisible();
  expect(await titles(page)).toEqual(["Pills", "Dentist", "Swimming"]);
  await expectAccessible(page, "the list");

  // Tab: only one row can be reached, just before the timeline.
  await row(page, "Pills").focus();
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "Dentist")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(list(page).getByRole("button", { name: "Arrange Dentist" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("region", { name: "Timeline" }).getByRole("button", { name: "Zoom out" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(row(page, "Dentist")).toBeFocused();

  // Move it past the next one: the row moves, and focus with it.
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Title")).toHaveValue("Dentist");
  await dialog.getByLabel("End").fill(on(21));
  await dialog.getByLabel("Start").fill(on(20));
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => titles(page)).toEqual(["Pills", "Swimming", "Dentist"]);
  await expect(row(page, "Dentist")).toBeFocused();

  // Deleting it leaves focus on what is nearest.
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => titles(page)).toEqual(["Pills", "Swimming"]);
  await expect(row(page, "Swimming")).toBeFocused();

  // Like a laptop waking up the next day. Pills wasn't done, so it stays.
  await page.clock.fastForward(12 * 3_600_000 + 60_000);
  await expect.poll(() => titles(page)).toEqual(["Pills", "Tomorrow"]);
  await expect(row(page, "Tomorrow")).toBeFocused();
});

test("the list is beside the timeline when there is room, and above it otherwise", async ({ page }) => {
  await atNoon(page);
  const user = username("todaysize");
  await register(page, user, "Sizes");
  await expectSignedIn(page, user);
  for (let i = 0; i < 9; i++) await add(page, `Task ${i}`, on(9 + i), on(10 + i));
  await add(page, "Parents' evening at the new school building, room Donaudampfschifffahrtsgesellschaft", on(19), on(20));
  await expect(timelineItem(page, "Task 3")).toBeVisible();

  for (const [width, text, beside] of [
    [320, 100, false],
    [390, 100, false],
    [390, 200, false],
    [768, 100, false],
    [1280, 100, true],
    [1280, 200, false],
    [1920, 100, true],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    await expectFits(page, `${width}px, ${text}% text`);
    await row(page, "Task 0").focus();
    const at = `${width}px, ${text}% text`;
    const m = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const ul = document.querySelector(".task-list-rows")!;
      return {
        list: box(".task-list").toJSON() as DOMRect,
        ul: ul.getBoundingClientRect().toJSON() as DOMRect,
        timeline: box(".timeline").toJSON() as DOMRect,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        inside: ul.scrollWidth - ul.clientWidth,
        cut: Array.from(ul.querySelectorAll("button")).some((b) => b.scrollWidth > b.clientWidth),
        lowest: Math.min(...Array.from(ul.querySelectorAll("button")).map((b) => b.getBoundingClientRect().height)),
      };
    });
    expect(m.page, `the page scrolls sideways at ${at}`).toBeLessThanOrEqual(0);
    expect(m.inside, `the list scrolls sideways at ${at}`).toBeLessThanOrEqual(0);
    expect(m.cut, `text is cut off at ${at}`).toBe(false);
    expect(m.lowest, at).toBeGreaterThanOrEqual(24);
    if (beside) {
      expect(m.list.right, at).toBeLessThan(m.timeline.left);
      expect(m.ul.bottom, at).toBeLessThanOrEqual(m.timeline.bottom + 1);
    } else {
      expect(m.list.bottom, at).toBeLessThan(m.timeline.top);
      expect(m.ul.height, at).toBeLessThanOrEqual(0.4 * 844 + 1);
    }
    // The last row can be reached and read.
    await page.keyboard.press("End");
    await expect(row(page, "Parents' evening")).toBeFocused();
    await expect(row(page, "Parents' evening")).toBeInViewport();
  }
  await page.emulateMedia({ forcedColors: "active" });
  await expectAccessible(page, "the list in forced colours");
});
