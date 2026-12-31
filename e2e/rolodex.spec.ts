import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, localInput, register, timelineItem, username } from "./helpers.js";

/** Moments ten minutes apart, around now: more than fit in the view. */
async function crowd(page: Page, name: string) {
  const user = username(name);
  await register(page, user, name);
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill("Dentist");
  await page.getByLabel("Start time").fill(localInput(5));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Dentist")).toBeVisible();
  for (let i = 0; i < 34; i++) {
    await page.getByLabel("Event title").fill(`Item ${String(i).padStart(2, "0")}`);
    await page.getByLabel("Start time").fill(localInput((i - 17) * 10));
    await page.getByRole("button", { name: "Add event" }).click();
    await expect(page.getByLabel("Event title")).toHaveValue("");
  }
  await page.getByRole("button", { name: "Layout options" }).click();
}

const layout = async (page: Page, value: string, base: number) => {
  await page.locator(".timeline-controls-panel select").first().selectOption(value);
  await page.locator(".timeline-controls-panel select").nth(1).selectOption({ index: base });
};
const current = (page: Page) => page.locator(".timeline-names [aria-current]");
/** How far the highlighted name, and its event's start, are from the middle. */
const offCentre = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector(".timeline-viewport")!.getBoundingClientRect();
    const name = document.querySelector(".timeline-name-current")!.getBoundingClientRect();
    const middle = view.top + view.height / 2;
    const gutter = document.querySelector(".timeline-names .name-lines")!.getBoundingClientRect();
    // The line that ends in the middle starts at the event.
    const lines = document.querySelector(".timeline-names .name-lines path")!.getAttribute("d")!.split("M").slice(1);
    const ends = lines.map((line) => line.match(/-?[\d.]+/g)!.map(Number) as [number, number, number, number]);
    const own = ends.reduce((a, b) =>
      Math.abs(gutter.top + a[3] - middle) < Math.abs(gutter.top + b[3] - middle) ? a : b
    );
    return Math.max(Math.abs(name.top + name.height / 2 - middle), Math.abs(gutter.top + own[1] - middle));
  });

test("names that don't fit are a list that moves the timeline", async ({ page }) => {
  test.setTimeout(120_000);
  await crowd(page, "rolodex");
  const scale = page.locator(".timeline-scale");
  for (const [width, text] of [[1280, 100], [390, 100], [390, 200]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    for (const direction of ["forward", "reverse"]) {
      for (const base of [0, 1]) {
        const at = `${width}px, ${text}%, ${direction}, base ${base}`;
        await layout(page, `vertical:${direction}`, base);
        await page.getByRole("button", { name: "Now" }).click();
        await page.locator(".timeline-viewport").scrollIntoViewIfNeeded();
        await expect(page.getByTestId("names-crowded"), at).toBeVisible();
        const zoom = await scale.textContent();
        const names = (await page.locator(".timeline-names").boundingBox())!;
        await page.mouse.move(names.x + names.width / 2, names.y + names.height / 2);
        const seen: string[] = [];
        for (let i = 0; i < 4; i++) {
          await page.mouse.wheel(0, 100);
          await page.waitForTimeout(250);
          seen.push((await current(page).textContent())!);
          expect(await offCentre(page), at).toBeLessThan(1.5);
        }
        expect(new Set(seen).size, at).toBe(4);
        expect(await scale.textContent(), at).toBe(zoom);
        // Names keep apart, inside the view.
        const problems = await page.evaluate(() => {
          const view = document.querySelector(".timeline-viewport")!.getBoundingClientRect();
          const boxes = Array.from(document.querySelectorAll(".timeline-name:not(.timeline-name-left-out) button"))
            .map((e) => e.getBoundingClientRect())
            .sort((a, b) => a.top - b.top);
          return boxes.flatMap((box, i) => [
            ...(box.top < view.top - 1 || box.bottom > view.bottom + 1 ? ["outside"] : []),
            ...(box.left < view.left - 1 || box.right > view.right + 1 ? ["too wide"] : []),
            ...(box.height < 23.9 ? ["too small"] : []),
            ...(i > 0 && box.top < boxes[i - 1]!.bottom - 1
              ? [`${box.top} is over ${boxes[i - 1]!.bottom}, heights ${boxes[i - 1]!.height} and ${box.height}`]
              : []),
          ]);
        });
        expect(problems, at).toEqual([]);
        await page.mouse.move(0, 0);
      }
    }
  }
  await expectAccessible(page, "crowded names");
  await page.emulateMedia({ forcedColors: "active" });
  await expectAccessible(page, "crowded names in forced colours");
});

test("crowded names can be dragged, clicked and used by keyboard", async ({ page }) => {
  test.setTimeout(120_000);
  await crowd(page, "rolodexuse");
  await layout(page, "vertical:forward", 0);
  await page.locator(".timeline-viewport").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("names-crowded")).toBeVisible();

  const before = await current(page).textContent();
  const box = (await current(page).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 40, { steps: 4 });
  await page.mouse.move(x, y - 80, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(current(page)).not.toHaveText(before!);
  await page.waitForTimeout(300);
  expect(await offCentre(page)).toBeLessThan(1.5);
  await expect(page.getByRole("button", { name: /^Undo change/ })).toHaveCount(0);

  // One click opens, and closing gives the focus back.
  const label = (await current(page).textContent())!;
  await current(page).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(current(page)).toBeFocused();
  await expect(current(page)).toHaveText(label);

  // Tab goes on to the next, which is then in the middle.
  await page.keyboard.press("Tab");
  await expect(current(page)).toBeFocused();
  await expect(current(page)).not.toHaveText(label);
  await page.waitForTimeout(300);
  expect(await offCentre(page)).toBeLessThan(1.5);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("timeline-announcer")).toContainText("moved to");
  await expect(current(page)).toBeFocused();
  await page.waitForTimeout(1500);
  await expect(current(page)).toBeFocused();

  // Scrolled far away from the name with focus, the middle one gets it.
  const names = (await page.locator(".timeline-names").boundingBox())!;
  await page.mouse.move(names.x + names.width / 2, names.y + names.height / 2);
  for (let i = 0; i < 17; i++) await page.mouse.wheel(0, -100);
  await expect(current(page)).toHaveText(/Item 0\d/);
  await expect(current(page)).toBeFocused();
  if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/rolodex.png` });
});
