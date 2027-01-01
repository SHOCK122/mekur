import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, timelineItem, username, withHorizontalLayout } from "./helpers.js";

const LAYOUTS = ["horizontal:forward", "horizontal:reverse", "vertical:forward", "vertical:reverse"];
const dialog = (page: Page) => page.getByRole("dialog", { name: "New event" });

/** A point on the canvas, clear of its edges, as a fraction along time. */
async function spot(page: Page, layout: string, along: number) {
  await page.locator(".timeline-viewport").scrollIntoViewIfNeeded();
  const box = (await page.locator(".timeline-viewport").boundingBox())!;
  return layout.startsWith("horizontal")
    ? { x: box.x + box.width * along, y: box.y + box.height * 0.4 }
    : { x: box.x + box.width * 0.6, y: box.y + box.height * along };
}

/** The view is a day around now. How far the start is from where it was
 * clicked, in minutes. */
async function minutesOff(page: Page, layout: string, along: number): Promise<number> {
  const value = await dialog(page).getByLabel("Start time").inputValue();
  const fraction = layout.endsWith("forward") ? along : 1 - along;
  const expected = Date.now() + (fraction - 0.5) * 24 * 3_600_000;
  expect(new Date(value).getMinutes() % 15).toBe(0);
  return Math.abs(new Date(value).getTime() - expected) / 60_000;
}

test("clicking an empty spot adds an event there, in every layout", async ({ page }) => {
  const user = username("clickadd");
  await register(page, user, "Click");
  await expectSignedIn(page, user);
  await page.getByRole("button", { name: "Layout options" }).click();
  const directions = page.locator(".timeline-controls-panel select").first();
  const bases = page.locator(".timeline-controls-panel select").nth(1);

  for (const layout of LAYOUTS) {
    await directions.selectOption(layout);
    for (const base of [0, 1]) {
      await bases.selectOption({ index: base });
      const { x, y } = await spot(page, layout, 0.3);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 2, y + 2);
      await page.mouse.up();
      await expect(dialog(page).getByLabel("Event title")).toBeFocused();
      expect(await minutesOff(page, layout, 0.3), `${layout}, base ${base}`).toBeLessThan(15);
      const scrolled = await page.evaluate(() => scrollY);
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toBeHidden();
      await expect(page.locator(".timeline-viewport")).toBeFocused();
      expect(await page.evaluate(() => scrollY)).toBe(scrolled);
    }
  }

  // Dragging pans, also when it ends outside the timeline.
  const { x, y } = await spot(page, LAYOUTS[3]!, 0.5);
  const box = (await page.locator(".timeline").boundingBox())!;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 40);
  await page.mouse.move(x, Math.max(2, box.y - 10));
  await page.mouse.up();
  await expect(page.getByTestId("present-indicator")).toBeHidden();
  await expect(dialog(page)).toBeHidden();
  await page.getByRole("button", { name: "Now" }).click();
  await page.mouse.move(x, y);
  await expect(page.getByTestId("present-indicator")).toBeVisible();

  // What was typed below is kept, and adding shows the event.
  await page.getByLabel("Event title").fill("Bed");
  await page.mouse.click(x, y - 60);
  await expect(dialog(page).getByLabel("Event title")).toHaveValue("Bed");
  await expectAccessible(page, "the new-event dialog");
  await dialog(page).getByLabel("Event title").pressSequentially("time");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeHidden();
  await expect(timelineItem(page, "Bedtime")).toBeVisible();

  // A click on an event opens that one.
  await timelineItem(page, "Bedtime").click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog(page)).toBeHidden();
});

test("the keyboard adds an event in the middle of the view", async ({ page }) => {
  await withHorizontalLayout(page);
  const user = username("keyadd");
  await register(page, user, "Keys");
  await expectSignedIn(page, user);
  const button = page.getByRole("button", { name: "New event" });
  await button.focus();
  await page.keyboard.press("Enter");
  expect(await minutesOff(page, "horizontal:forward", 0.5)).toBeLessThan(15);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  // Later in the day, to tell the view staying from it starting afresh.
  await page.getByRole("button", { name: "Move forward in time" }).click();
  await button.focus();
  await page.keyboard.press("Enter");
  expect(await minutesOff(page, "horizontal:forward", 0.75)).toBeLessThan(15);
  await page.keyboard.type("Stretch");
  await page.keyboard.press("Enter");
  await expect(timelineItem(page, "Stretch")).toBeVisible();
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await minutesOff(page, "horizontal:forward", 0.75)).toBeLessThan(15);
});

test.describe("by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const layout of ["horizontal:forward", "vertical:forward"]) test(`a tap adds an event, and a swipe pans or scrolls the page (${layout})`, async ({ page }) => {
    const across = layout.startsWith("horizontal");
    if (across) await withHorizontalLayout(page);
    const user = username(across ? "tapadd" : "tapdown");
    await register(page, user, "Tap");
    await expectSignedIn(page, user);
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const client = await page.context().newCDPSession(page);
    const swipe = async (x: number, y: number, dx: number, dy: number) => {
      const touch = (type: string, points: object[]) =>
        client.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints: points as never });
      await touch("touchStart", [{ x, y }]);
      for (let i = 1; i <= 8; i++) await touch("touchMove", [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }]);
      await touch("touchEnd", []);
      await page.waitForTimeout(400);
      // On a busy computer the browser can take longer to finish a swipe, and
      // seems to ignore a tap until then.
      await page.evaluate(async () => {
        for (let last = NaN, still = 0; still < 15; last = scrollY) {
          still = scrollY === last ? still + 1 : 0;
          await new Promise(requestAnimationFrame);
        }
      });
    };

    const now = page.getByTestId("present-indicator");
    const panned = async () => {
      const box = (await now.boundingBox())!;
      const view = (await page.locator(".timeline-viewport").boundingBox())!;
      return across ? box.x - view.x : box.y - view.y;
    };
    const { x, y } = await spot(page, layout, 0.5);
    const [start, scrolled] = [await panned(), await page.evaluate(() => scrollY)];
    await swipe(x, y, across ? -120 : 0, across ? 0 : -120);
    await expect(dialog(page)).toBeHidden();
    expect(start - (await panned())).toBeGreaterThan(80);
    expect(await page.evaluate(() => scrollY)).toBe(scrolled);
    await page.getByRole("button", { name: "Now" }).tap();
    const before = await page.evaluate(() => scrollY);
    // With time down, the page scrolls from the times beside the timeline.
    const again = await spot(page, layout, 0.5);
    const times = (await page.locator(".timeline-labels").boundingBox())!;
    if (!across) expect(times.width).toBeGreaterThanOrEqual(44);
    await swipe(across ? again.x : times.x + times.width / 2, again.y, 0, -150);
    await expect(dialog(page)).toBeHidden();
    expect(await page.evaluate(() => scrollY)).not.toBe(before);

    const tap = await spot(page, layout, 0.7);
    await page.touchscreen.tap(tap.x, tap.y);
    await expect(dialog(page)).toBeVisible();
    expect(await minutesOff(page, layout, 0.7)).toBeLessThan(15);
    // Both fields show the date and the time in full, also at 200% text.
    const cut = await dialog(page).locator("input[type=datetime-local]").evaluateAll((fields) =>
      fields.filter((field) => field.scrollWidth > field.clientWidth + 1).length
    );
    expect(cut).toBe(0);
    await dialog(page).getByLabel("Event title").fill("Swim");
    await dialog(page).getByRole("button", { name: "Add event" }).tap();
    await expect(timelineItem(page, "Swim")).toBeVisible();
  });
});
