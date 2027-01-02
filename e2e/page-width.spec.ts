import { expect, test } from "@playwright/test";
import { expectAccessible, expectFits, localInput, register, tabTo, timelineItem, username } from "./helpers.js";

/** Width of the window, and of the text in percent. */
const SIZES: [number, number][] = [
  [320, 100],
  [320, 200],
  [390, 100],
  [390, 200],
  [768, 100],
  [768, 200],
  [1280, 100],
  [1280, 200],
  [1920, 100],
  [2560, 100],
];

test("the timeline uses the window's width, and the forms stay readable", async ({ page }) => {
  await register(page, username("width"), "Width");
  await page.getByLabel("Event title").fill("Dentist");
  await page.getByLabel("Start time").fill(localInput(30));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Dentist")).toBeVisible();
  await page.getByRole("button", { name: "Layout options" }).click();
  const directions = page.locator(".timeline-controls-panel select").first();
  const bases = page.locator(".timeline-controls-panel select").nth(1);

  for (const [width, text] of SIZES) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    await expectFits(page, `${width}px, ${text}% text`);
    for (const direction of ["horizontal:forward", "horizontal:reverse", "vertical:forward", "vertical:reverse"]) {
      await directions.selectOption(direction);
      const count = await bases.locator("option").count();
      for (let base = 0; base < count; base++) {
        await bases.selectOption({ index: base });
        const at = `${width}px, ${text}% text, ${direction}, base ${base}`;
        const measured = await page.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            window: document.documentElement.clientWidth,
            card: box(".schedule").toJSON() as DOMRect,
            views: box(".schedule-views").width,
            timeline: box(".timeline-frame").width,
            list: box(".task-list").width,
            form: box(".event-form").width,
            header: box(".app-header").toJSON() as DOMRect,
            rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
          };
        });
        expect(measured.overflow, `scrolls sideways at ${at}`).toBeLessThanOrEqual(0);
        // At most the page's margin, the card's padding and its border.
        expect(measured.views, at).toBeGreaterThan(measured.window - 2 * (64 + 32 + 1) - 1);
        expect(measured.views / measured.window, at).toBeGreaterThan(0.82);
        // All of it, or what the list beside it leaves.
        const beside = measured.views >= 50 * measured.rem;
        const left = beside ? measured.views - measured.list - 1.5 * measured.rem : measured.views;
        expect(measured.timeline, at).toBeCloseTo(left, 0);
        expect(measured.card.left, at).toBeGreaterThanOrEqual(12);
        expect(measured.form, at).toBeLessThanOrEqual(35 * measured.rem);
        expect(measured.header.width, at).toBeLessThanOrEqual(35 * measured.rem);
        expect(measured.header.left, at).toBe(measured.card.left);
      }
    }
  }
});

test("an event on a wide timeline opens by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await register(page, username("widekeys"), "Wide keys");
  await page.getByLabel("Event title").fill("Dentist");
  await page.getByLabel("Start time").fill(localInput(30));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Dentist")).toBeVisible();
  await expectAccessible(page, "a wide timeline");
  await page.locator(".timeline-viewport").focus();
  await tabTo(page, "Dentist");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeInViewport();
});
