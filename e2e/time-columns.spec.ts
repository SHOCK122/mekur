import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, localInput, register, timelineItem, username } from "./helpers.js";

const handle = (page: Page) => page.getByRole("button", { name: "Time columns" });
const columns = (page: Page) =>
  page.locator(".time-column").evaluateAll((all) => all.map((c) => (c as HTMLElement).dataset.column));

async function setup(page: Page, name: string) {
  const user = username(name);
  await register(page, user, "Columns");
  await expectSignedIn(page, user);
  for (const [title, start, end] of [["Parents' evening at the new school", -60, 90], ["Dentist", 120, 180]] as const) {
    await page.getByLabel("Event title").fill(title);
    await page.getByLabel("Start time").fill(localInput(start));
    await page.getByLabel("End time (optional)").fill(localInput(end));
    await page.getByRole("button", { name: "Add event" }).click();
    await expect(timelineItem(page, title)).toBeVisible();
  }
}

/** Everything that is wrong with where things are, with the columns open. */
const problems = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const rect = (e: Element) => e.getBoundingClientRect();
    const all = (selector: string) => Array.from(document.querySelectorAll(selector));
    const frame = rect(document.querySelector(".timeline-frame")!);
    const stack = rect(document.querySelector(".timeline-stack")!);
    const view = rect(document.querySelector(".timeline-viewport")!);
    const reverse = document.querySelector(".timeline-viewport")!.classList.contains("direction-reverse");
    const parts = [...all(".time-columns .timeline-labels"), ...all(".time-column"), ...all(".time-handle")];
    parts.reduce((left, part) => {
      if (rect(part).left < left - 0.5) found.push(`${part.className} covers what is before it`);
      return part.classList.contains("time-handle") ? left : rect(part).right;
    }, stack.right);
    for (const part of parts) if (rect(part).right > frame.right + 0.5) found.push(`${part.className} sticks out`);
    if (document.documentElement.scrollWidth > innerWidth) found.push("the page scrolls sideways");
    for (const name of all(".timeline-name:not(.timeline-name-left-out) button")) {
      if (rect(name).right > stack.right + 0.5 || rect(name).left < stack.left - 0.5) found.push("a name is covered");
      if (rect(name).width < 23.9) found.push("a name is too narrow to hit");
    }
    for (const value of all(".time-column-value > span, .time-column-mark")) {
      const column = rect(value.closest(".time-column")!);
      if (rect(value).left < column.left - 0.5 || rect(value).right > column.right + 0.5) found.push(`${value.textContent} is cut off`);
    }
    // The middle values are in the middle of the timeline.
    for (const value of all(".time-column-middle")) {
      if (Math.abs(rect(value).top + rect(value).height / 2 - (view.top + view.height / 2)) > 1.5) found.push("not in the middle");
    }
    // Each time or label is just after its own line in the timeline.
    const marks = all(".time-column-mark, .timeline-label:not(.timeline-label-pinned)");
    if (marks.length < 2) found.push("nothing says what the lines are");
    const lines = all(".timeline-canvas .grid-line")
      .flatMap((path) => path.getAttribute("d")!.split("M").slice(1).map((line) => Number(line.split(/[ HV]/)[1])))
      .map((y) => view.top + y);
    for (const mark of marks) {
      const edge = reverse ? rect(mark).bottom + 4 : rect(mark).top - 4;
      if (!lines.some((y) => Math.abs(y - edge) < 1.5)) found.push(`${mark.textContent} is not at a line`);
    }
    return found;
  });

// Widths differ by font, and so does what fits.
for (const font of ["", "serif", "monospace"]) test(`time columns open, close, line up and fit, in every vertical layout (${font || "own"} font)`, async ({ page }) => {
  test.setTimeout(120_000);
  await setup(page, `columns${font}`);
  if (font) await page.addStyleTag({ content: `* { font-family: ${font} !important; }` });
  await page.getByRole("button", { name: "Layout options" }).click();
  const selects = page.locator(".timeline-controls-panel select");
  for (const [width, text] of [[1280, 100], [390, 100], [390, 200]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    for (const direction of ["forward", "reverse"]) {
      for (const base of [0, 1]) {
        const at = `${width}px, ${text}%, ${direction}, base ${base}`;
        await selects.first().selectOption(`vertical:${direction}`);
        await selects.nth(1).selectOption({ index: base });
        // The button is clear of events and names.
        const target = (await handle(page).boundingBox())!;
        expect(Math.min(target.width, target.height), at).toBeGreaterThanOrEqual(24);
        await handle(page).click();
        await page.waitForTimeout(100);
        // With little room, the month is with the day. The rest always stays.
        const there = await columns(page);
        expect(there.slice(0, 2), at).toEqual(["time", "day"]);
        const middle = await page.locator("[data-column=day] .time-column-middle > span").count();
        expect(middle, at).toBe(there.includes("month") ? 2 : 3);
        if (text === 100) expect(there, at).toContain("month");
        expect(await problems(page), at).toEqual([]);
        if (process.env.PICTURES) {
          await page.locator(".timeline-viewport").scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${process.env.PICTURES}/columns-${width}-${text}-${direction}-${base}.png` });
        }
        if (base === 0) {
          // Zoomed out the times go, and the gridlines' labels are there.
          for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom out" }).click();
          await page.waitForTimeout(600);
          expect((await columns(page))[0], at).toBe("day");
          expect(await problems(page), `zoomed out, ${at}`).toEqual([]);
          if (process.env.PICTURES && !font && direction === "forward") {
            await page.screenshot({ path: `${process.env.PICTURES}/labels-${width}-${text}.png` });
          }
          for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click();
          await page.waitForTimeout(400);
        }
        await handle(page).click();
        await expect(page.locator(".time-column"), at).toHaveCount(0);
      }
    }
  }
});

test("time columns by mouse, keyboard and zoom", async ({ page }) => {
  await setup(page, "columnuse");
  const frame = (await page.locator(".timeline-frame").boundingBox())!;
  const y = Math.max(20, frame.y + 60);
  await page.mouse.move(frame.x + frame.width / 2, y);
  await expect(handle(page)).not.toHaveClass(/time-handle-full/);
  await page.mouse.move(frame.x + frame.width - 40, y);
  await expect(handle(page)).toHaveClass(/time-handle-full/);
  await page.mouse.down();
  await page.mouse.up();
  await expect(handle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectAccessible(page, "open time columns");
  await page.emulateMedia({ forcedColors: "active" });
  await expectAccessible(page, "open time columns in forced colours");
  await page.emulateMedia({ forcedColors: "none" });

  const seen = new Set<string>();
  for (let i = 0; i < 14; i++) {
    seen.add((await columns(page)).join());
    await page.getByRole("button", { name: "Zoom out" }).click();
    await page.waitForTimeout(250);
  }
  expect([...seen]).toEqual(["time,day,month", "day,month", "month", "year"]);

  await handle(page).focus();
  await page.keyboard.press("Enter");
  await expect(handle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(handle(page)).toBeFocused();
  await expectAccessible(page, "closed time columns");
});
