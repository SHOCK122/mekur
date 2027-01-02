import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, username } from "./helpers.js";

const column = (page: Page, name: string) => page.getByRole("spinbutton", { name });
const said = (page: Page, name: string) => column(page, name).getAttribute("aria-valuetext");
const day = (offset: number) => (page: Page) =>
  page.evaluate((days) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  }, offset);

async function open(page: Page, name: string) {
  const user = username(name);
  await register(page, user, "Scrub");
  await expectSignedIn(page, user);
  await page.getByRole("button", { name: "Time columns" }).click();
  await expect(column(page, "Day")).toBeVisible();
  await page.locator(".timeline-viewport").scrollIntoViewIfNeeded();
}

test("the timeline moves with its columns, by mouse and keyboard", async ({ page }) => {
  await open(page, "scrub");
  const scale = await page.locator(".timeline-scale").textContent();
  const box = (await column(page, "Day").boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const row = (await page.locator("[data-column=day] .time-column-value").first().boundingBox())!.height;

  // Slowly, one row up is one day later. The value follows the mouse.
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(x, y - (row * i) / 20);
    await page.waitForTimeout(25);
    if (i === 10) {
      const today = page.locator("[data-column=day] .time-column-value", { hasText: new RegExp(`^${new Date().getDate()}\\D`) });
      const at = (await today.first().boundingBox())!;
      expect(Math.abs(at.y + at.height / 2 - (y - row / 2))).toBeLessThan(6);
      if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/scrub.png` });
    }
  }
  await page.mouse.up();
  expect(await said(page, "Day")).toBe(await day(1)(page));

  // Thrown, it stops when the drag does.
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 400, { steps: 3 });
  const stopped = await said(page, "Day");
  await page.waitForTimeout(400);
  expect(await said(page, "Day")).toBe(stopped);
  await page.mouse.up();
  expect(await said(page, "Day")).toBe(stopped);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // A click on the next day puts its start at the start of the view.
  await page.getByRole("button", { name: "Now" }).click();
  await page.mouse.click(x, y + row);
  await expect(page.getByTestId("day-in-view")).toContainText(`Earliest day in view: ${await day(1)(page)}`);
  /** The topmost time, and how far it is from the top. */
  const first = () =>
    page.evaluate(() => {
      const top = document.querySelector(".timeline-viewport")!.getBoundingClientRect().top;
      return Array.from(document.querySelectorAll(".time-column-mark"))
        .map((mark) => ({ text: mark.textContent!, y: mark.getBoundingClientRect().top - top }))
        .sort((a, b) => a.y - b.y)[0]!;
    });
  expect((await first()).text).toMatch(/^(12:00.AM|0?0:00)$/);
  expect((await first()).y).toBeLessThan(8);
  // And on a time, that time.
  const third = page.locator(".time-column-mark").nth(2);
  const time = await third.textContent();
  await third.click({ force: true });
  await expect.poll(async () => (await first()).text).toBe(time);
  expect((await first()).y).toBeLessThan(8);
  expect(await page.locator(".timeline-scale").textContent()).toBe(scale);

  // With a mouse, the times move the timeline too.
  await page.getByRole("button", { name: "Now" }).click();
  const times = (await column(page, "Time").boundingBox())!;
  const before = await said(page, "Time");
  await page.mouse.move(times.x + 10, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(times.x + 10, y - i * 5);
    await page.waitForTimeout(25);
  }
  await page.mouse.up();
  expect(await said(page, "Time")).not.toBe(before);

  await page.getByRole("button", { name: "Now" }).click();
  await column(page, "Day").focus();
  await page.keyboard.press("ArrowUp");
  expect(await said(page, "Day")).toBe(await day(-1)(page));
  await page.keyboard.press("Tab");
  await expect(column(page, "Month")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(column(page, "Month")).toBeFocused();
  await expectAccessible(page, "time columns that can be moved");
});

test("a drag ends when the button is let go, wherever that is", async ({ page }) => {
  await open(page, "scrubaway");
  const canvas = (await page.locator(".timeline-canvas").boundingBox())!;
  for (const name of ["Day", "Month", "Time"]) {
    const box = (await column(page, name).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Out of the column in one movement, and let go there.
    await page.mouse.move(canvas.x + 100, y);
    await page.mouse.up();
    // The time says it to the minute, whichever column moved it.
    const before = await said(page, "Time");
    await page.mouse.move(x, y - 60, { steps: 5 });
    await page.mouse.move(x, y + 90, { steps: 10 });
    await page.mouse.move(x, y - 90, { steps: 10 });
    expect.soft(await said(page, "Time"), name).toBe(before);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test.describe("by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a finger on the day moves the timeline, and on the times it scrolls the page", async ({ page }) => {
    await open(page, "scrubtouch");
    const client = await page.context().newCDPSession(page);
    const swipe = async (name: string, dy: number) => {
      const view = (await page.locator(".timeline-viewport").boundingBox())!;
      const box = (await column(page, name).boundingBox())!;
      const [x, y] = [box.x + box.width / 2, Math.min(700, view.y + view.height / 2)];
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) =>
        client.send("Input.dispatchTouchEvent", { type, touchPoints: points });
      await touch("touchStart", [{ x, y }]);
      for (let i = 1; i <= 10; i++) {
        await touch("touchMove", [{ x, y: y + (dy * i) / 10 }]);
        await page.waitForTimeout(30);
      }
      await touch("touchEnd", []);
      await page.waitForTimeout(400);
    };
    const scrolled = () => page.evaluate(() => scrollY);
    const [before, top] = [await said(page, "Day"), await scrolled()];
    await swipe("Day", -100);
    expect(await said(page, "Day")).not.toBe(before);
    expect(await scrolled()).toBe(top);

    const after = await said(page, "Day");
    await swipe("Time", -120);
    expect(await scrolled()).toBeGreaterThan(top + 50);
    expect(await said(page, "Day")).toBe(after);

    // A tap isn't a swipe: it goes to the time.
    // Which mark is far enough from the top depends on the time of day.
    const viewTop = (await page.locator(".timeline-viewport").boundingBox())!.y;
    const marks = await page.locator(".time-column-mark").all();
    const boxes = await Promise.all(marks.map((mark) => mark.boundingBox()));
    const index = boxes.findIndex((box) => box!.y - viewTop > 30);
    const time = (await marks[index]!.textContent())!;
    const box = boxes[index]!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const top = document.querySelector(".timeline-viewport")!.getBoundingClientRect().top;
          return Array.from(document.querySelectorAll(".time-column-mark"))
            .filter((m) => Math.abs(m.getBoundingClientRect().top - top) < 8)
            .map((m) => m.textContent);
        })
      )
      .toContain(time);
  });
});
