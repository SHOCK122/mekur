import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, localInput, register, timelineItem, username } from "./helpers.js";

async function add(page: Page, title: string, start: number, end?: number) {
  await page.getByLabel("Event title").fill(title);
  await page.getByLabel("Start time").fill(localInput(start));
  if (end !== undefined) await page.getByLabel("End time (optional)").fill(localInput(end));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, title)).toBeVisible();
}

async function choose(page: Page, layout: string, base?: number) {
  await page.locator(".timeline-controls-panel select").first().selectOption(layout);
  if (base !== undefined) await page.locator(".timeline-controls-panel select").nth(1).selectOption({ index: base });
}

const boxOf = async (page: Page, title: string) => (await timelineItem(page, title).boundingBox())!;
const LONG = "Parents' evening at the new school building";

test("vertical names are level, apart, in time order and joined to their events", async ({ page }) => {
  const user = username("names");
  await register(page, user, "Names");
  await expectSignedIn(page, user);
  await add(page, "Night shift", -900, 60);
  await add(page, "Bedtime", 30);
  await add(page, LONG, 35, 95);
  await add(page, "Swimming", 40, 100);
  await add(page, "Dentist", 300, 360);
  const inOrder = ["Night shift", "Bedtime", LONG, "Swimming", "Dentist"];
  await page.getByRole("button", { name: "Layout options" }).click();

  for (const [width, text] of [[1280, 100], [390, 100], [390, 200]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    for (const layout of ["vertical:forward", "vertical:reverse"]) {
      for (const base of [0, 1]) {
        await choose(page, layout, base);
        await page.waitForTimeout(100);
        const at = `${width}px, ${text}%, ${layout}, base ${base}`;
        const boxes: Awaited<ReturnType<typeof boxOf>>[] = [];
        for (const title of inOrder) boxes.push(await boxOf(page, title));
        if (layout.endsWith("reverse")) boxes.reverse();
        boxes.slice(1).forEach((box, i) => {
          expect(box.y, `${at}: ${i}`).toBeGreaterThanOrEqual(boxes[i]!.y + boxes[i]!.height - 0.5);
        });
        const problems = await page.evaluate(() => {
          const found: string[] = [];
          const rect = (e: Element) => e.getBoundingClientRect();
          const names = Array.from(document.querySelectorAll(".timeline-name .event-modal-label")).map(rect);
          const hit = (a: DOMRect, b: DOMRect) =>
            a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
          const view = rect(document.querySelector(".timeline-viewport")!);
          // When the stack scrolls, the names cover what passes under them.
          const covered = document.querySelector(".timeline-names-covering");
          const drawn = Array.from(
            document.querySelectorAll<SVGPathElement>(
              covered ? ".timeline-names .name-lines path" : ".name-lines path"
            )
          );
          let ends = 0;
          for (const path of drawn) {
            const origin = rect(path.ownerSVGElement!);
            for (const line of path.getAttribute("d")!.split("M").slice(1)) {
              ends++;
              // Every line is straight, so points along it will do.
              const piece = document.createElementNS("http://www.w3.org/2000/svg", "path");
              piece.setAttribute("d", `M${line}`);
              for (let i = 0; i <= 20; i++) {
                const { x, y } = piece.getPointAtLength((piece.getTotalLength() * i) / 20);
                const point = new DOMRect(origin.left + x, origin.top + y, 0.1, 0.1);
                if (names.some((name) => hit(name, point))) found.push("a line crosses a name");
              }
            }
          }
          if (ends < names.length) found.push("a name has no line");
          for (const event of Array.from(document.querySelectorAll(".event-modal"))) {
            const box = rect(event);
            if (box.width < 24 || box.height < 24) found.push(`a target of ${box.width}x${box.height}`);
            if (!covered && names.some((name) => hit(name, box))) found.push("a name covers an event");
          }
          if (names.some((name) => name.left < view.left - 1 || name.right > view.right + 1)) {
            found.push("a name leaves the view");
          }
          if (names.some((name) => name.height < 23.9)) found.push("a name is too small to hit");
          return found;
        });
        expect(problems, at).toEqual([]);
      }
    }
  }

  // Cut short, and in full on hover and on keyboard focus.
  const long = timelineItem(page, LONG);
  const cut = () => long.evaluate((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight + 1);
  await page.mouse.move(0, 0);
  expect(await cut()).toBe(true);
  await long.hover();
  expect(await cut()).toBe(false);
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: "Now" }).focus();
  await page.keyboard.press("Tab");
  await long.focus();
  expect(await cut()).toBe(false);
  await page.emulateMedia({ forcedColors: "active" });
  await expectAccessible(page, "vertical names in forced colours");
  await page.emulateMedia({ forcedColors: "none" });
  await expectAccessible(page, "vertical names");
});

test("in a vertical layout an event moves by dragging it, its name, or by keyboard", async ({ page }) => {
  const user = username("vdrag");
  await register(page, user, "Drag");
  await expectSignedIn(page, user);
  await add(page, "Dentist", 60, 180);
  await page.getByRole("button", { name: "Layout options" }).click();
  await choose(page, "vertical:forward", 0);
  await page.locator(".timeline-viewport").scrollIntoViewIfNeeded();

  const grab = async (x: number, y: number, dy: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + dy / 2);
    await page.mouse.move(x, y + dy);
    await page.mouse.up();
    await page.waitForTimeout(300);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  const middle = (box: { x: number; y: number; width: number; height: number }) =>
    [box.x + box.width / 2, box.y + box.height / 2] as const;

  let before = (await boxOf(page, "Dentist")).y;
  await grab(...middle((await page.locator(".event-modal").boundingBox())!), 60);
  let after = (await boxOf(page, "Dentist")).y;
  expect(after - before).toBeCloseTo(60, 0);

  before = after;
  await grab(...middle(await boxOf(page, "Dentist")), -40);
  after = (await boxOf(page, "Dentist")).y;
  expect(after - before).toBeCloseTo(-40, 0);

  before = after;
  await timelineItem(page, "Dentist").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("timeline-announcer")).toContainText("Dentist");
  expect((await boxOf(page, "Dentist")).y).toBeGreaterThan(before);
  await expect(timelineItem(page, "Dentist")).toBeFocused();

  // Clicking the event opens it, and closing goes back to its name.
  await page.mouse.click(...middle((await page.locator(".event-modal").boundingBox())!));
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(timelineItem(page, "Dentist")).toBeFocused();
});
