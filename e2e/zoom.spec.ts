import { expect, test } from "@playwright/test";
import { expectSignedIn, localInput, register, timelineItem, username, withHorizontalLayout } from "./helpers.js";

test("the zoom buttons zoom smoothly, and at once with reduced motion", async ({ page }) => {
  await withHorizontalLayout(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const user = username("zoe");
  await register(page, user, "Zoe Test");
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill("Lunch");
  await page.getByLabel("Start time").fill(localInput(60));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Lunch")).toBeVisible();

  /** Where the event is after each frame while `name` is pressed. */
  const positions = (name: string) =>
    page.evaluate(async (label) => {
      const at = () => document.querySelector(".event-modal")!.getBoundingClientRect().left;
      const seen = [at()];
      document.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!.click();
      const end = performance.now() + 500;
      while (performance.now() < end) {
        await new Promise((r) => requestAnimationFrame(r));
        if (at() !== seen.at(-1)) seen.push(at());
      }
      return seen;
    }, name);

  const smooth = await positions("Zoom in");
  expect(smooth.length).toBeGreaterThan(4);
  // Lunch is later than now, so zooming in moves it away from the middle.
  expect(smooth).toEqual([...smooth].sort((a, b) => a - b));

  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await positions("Zoom out")).toHaveLength(2);
});
