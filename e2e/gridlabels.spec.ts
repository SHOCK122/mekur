import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, localInput, register, timelineItem, username } from "./helpers.js";

/** Every pair of texts that overlap: gridline labels, event names, and the
 * cues for events out of view. */
const overlaps = (page: Page) =>
  page.evaluate(() => {
    const strip = document.querySelector(".timeline-labels")!.getBoundingClientRect();
    const boxes = Array.from(document.querySelectorAll(".timeline-label, .event-modal-label, .stack-cue"), (el) => {
      const r = el.getBoundingClientRect();
      const label = el.classList.contains("timeline-label");
      // The strip clips its labels at both ends.
      const box = label
        ? { l: Math.max(r.left, strip.left), r: Math.min(r.right, strip.right), t: r.top, b: r.bottom }
        : { l: r.left, r: r.right, t: r.top, b: r.bottom };
      return { label, name: el.textContent || el.className, ...box };
    });
    const found: string[] = [];
    boxes.forEach((a, i) => {
      if (a.label && (a.t < strip.top - 1 || a.b > strip.bottom + 1) && strip.width > strip.height) {
        found.push(`${a.name} sticks out of the strip`);
      }
      boxes.slice(i + 1).forEach((b) => {
        if (!a.label && !b.label) return;
        if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) found.push(`${a.name} / ${b.name}`);
      });
    });
    return found;
  });

const LAYOUTS = ["horizontal:forward", "horizontal:reverse", "vertical:forward", "vertical:reverse"];

for (const [name, size, text] of [
  ["a desktop", { width: 1200, height: 900 }, 100],
  ["a phone", { width: 390, height: 844 }, 100],
  ["a phone with text at 200%", { width: 390, height: 844 }, 200],
] as const) {
  test(`gridline labels on ${name}`, async ({ page }) => {
    await page.setViewportSize(size);
    const user = username(`lia${size.width}${text}`);
    await register(page, user, "Lia Test");
    await expectSignedIn(page, user);
    for (const title of ["Lunch", "Swimming lessons"]) {
      await page.getByLabel("Event title").fill(title);
      await page.getByLabel("Start time").fill(localInput(5));
      await page.getByRole("button", { name: "Add event" }).click();
      await expect(timelineItem(page, title)).toBeVisible();
    }
    await page.addStyleTag({ content: `html { font-size: ${text}% }` });
    await page.getByRole("button", { name: "Layout options" }).click();

    for (const layout of LAYOUTS) {
      await page.locator(".timeline-controls-panel select").first().selectOption(layout);
      for (let i = 0; i < 24; i++) {
        // From a day in towards minutes, then out towards years.
        await page.evaluate(async (deltaY) => {
          const element = document.querySelector(".timeline-viewport")!;
          element.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }, i < 8 ? -310 : 390);
        expect(await overlaps(page), `${layout}, step ${i}`).toEqual([]);
        expect(await page.locator(".timeline-label").count(), `${layout}, step ${i}`).toBeGreaterThan(0);
      }
      await page.evaluate(() =>
        document
          .querySelector(".timeline-viewport")!
          .dispatchEvent(new WheelEvent("wheel", { deltaY: -4080, bubbles: true, cancelable: true }))
      );
    }
    await expectAccessible(page, "the timeline with labels");
  });
}

test("gridline labels never rest half-faded", async ({ page }) => {
  const user = username("lou");
  await register(page, user, "Lou Test");
  await expectSignedIn(page, user);
  const strengths = () =>
    page.locator(".timeline-label").evaluateAll((all) => all.map((el) => Number(getComputedStyle(el).opacity)));

  await expect(page.locator(".timeline-label").first()).toBeVisible();
  let halfFaded = 0;
  // Slowly enough to meet the narrow range where text fades, twice.
  for (let i = 0; i < 250 && halfFaded < 2; i++) {
    const seen = await page.evaluate(async () => {
      const element = document.querySelector(".timeline-viewport")!;
      element.dispatchEvent(new WheelEvent("wheel", { deltaY: -4, bubbles: true, cancelable: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return Array.from(document.querySelectorAll(".timeline-label"), (el) => Number(getComputedStyle(el).opacity));
    });
    if (!seen.some((s) => s < 0.94)) continue;
    halfFaded++;
    await expect.poll(async () => Math.min(...(await strengths())), { timeout: 2000 }).toBeGreaterThanOrEqual(0.949);
  }
  expect(halfFaded).toBe(2);
});
