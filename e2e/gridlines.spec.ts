import { expect, test, type Page } from "@playwright/test";
import { expectSignedIn, localInput, register, timelineItem, username, withHorizontalLayout } from "./helpers.js";

const viewport = (page: Page) => page.locator(".timeline-viewport");

/** Each level's strength and the places of its lines, in px. */
const levels = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll<SVGPathElement>(".timeline-canvas .timeline-grid path"), (path) => [
        path.dataset.level!,
        {
          opacity: Number(path.getAttribute("opacity")),
          at: (path.getAttribute("d")!.match(/M[\d.-]+ /g) ?? []).map((m) => Number(m.slice(1))),
        },
      ])
    )
  );

test("gridlines follow the zoom, stay behind the events and never take input", async ({ page }) => {
  await withHorizontalLayout(page);
  const user = username("gil");
  await register(page, user, "Gil Test");
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill("Lunch");
  await page.getByLabel("Start time").fill(localInput(1));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Lunch")).toBeVisible();

  await test.step("zooming from a week to an hour, nothing appears suddenly", async () => {
    await viewport(page).hover();
    await page.mouse.wheel(0, Math.log(7) / 0.002);
    await expect(page.locator(".timeline-scale")).toHaveText("1 week");
    const frames = await page.evaluate(async () => {
      const element = document.querySelector(".timeline-viewport")!;
      const lines = () => document.querySelector(".timeline-canvas .timeline-grid")!.innerHTML;
      const seen: Record<string, number>[] = [];
      for (let i = 0; i < 260; i++) {
        const drawn = lines();
        element.dispatchEvent(new WheelEvent("wheel", { deltaY: -10, bubbles: true, cancelable: true }));
        // Until this step is drawn. A busy computer takes longer, and two
        // steps in one frame would rightly change the lines twice as much.
        for (let n = 0; n < 60 && lines() === drawn; n++) await new Promise((r) => requestAnimationFrame(r));
        const now: Record<string, number> = {};
        document.querySelectorAll<SVGPathElement>(".timeline-canvas .timeline-grid path").forEach((path) => {
          now[path.dataset.level!] = Number(path.getAttribute("opacity"));
        });
        seen.push(now);
      }
      return seen;
    });
    await expect(page.locator(".timeline-scale")).toHaveText("1 hour");
    expect(frames[0]!.day).toBeGreaterThan(0);
    expect(frames[0]!.hour ?? 0).toBe(0);
    expect(frames.at(-1)!.quarter).toBeGreaterThan(0.5);
    let largest = 0;
    for (const [i, now] of frames.slice(1).entries()) {
      for (const level of Object.keys({ ...now, ...frames[i] })) {
        largest = Math.max(largest, Math.abs((now[level] ?? 0) - (frames[i]![level] ?? 0)));
      }
    }
    // Each step here zooms 2%, over which a level gains a few percent.
    expect(largest).toBeLessThan(0.06);
  });

  await test.step("dragging from a line pans, and an event on a line opens", async () => {
    const box = (await viewport(page).boundingBox())!;
    const before = await levels(page);
    const line = before.quarter!.at.find((x) => x > 20 && x < box.width - 100)!;
    await page.mouse.move(box.x + 1 + line, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 1 + line + 60, box.y + 40, { steps: 5 });
    await page.mouse.up();
    const after = (await levels(page)).quarter!.at;
    expect(after.some((x) => Math.abs(x - line - 60) <= 1.5)).toBe(true);

    await page.getByRole("button", { name: "Now", exact: true }).click();
    await timelineItem(page, "Lunch").click();
    await expect(page.getByRole("dialog", { name: "Edit Lunch" })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("lines reach across the whole stack in every layout", async () => {
    await page.getByRole("button", { name: "Layout options" }).click();
    for (const layout of ["horizontal:forward", "horizontal:reverse", "vertical:forward", "vertical:reverse"]) {
      await page.locator(".timeline-controls-panel select").first().selectOption(layout);
      const sizes = await page.evaluate(() => {
        const size = (selector: string) => {
          const { width, height } = document.querySelector(selector)!.getBoundingClientRect();
          return [Math.round(width), Math.round(height)];
        };
        return { grid: size(".timeline-canvas .timeline-grid"), canvas: size(".timeline-canvas") };
      });
      expect(sizes.grid, layout).toEqual(sizes.canvas);
      expect(await page.locator(".timeline-canvas .timeline-grid path").count(), layout).toBeGreaterThan(1);
    }
  });
});
