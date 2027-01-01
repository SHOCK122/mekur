import { expect, test } from "@playwright/test";
import { expectAccessible, expectSignedIn, localInput, register, signIn, tabTo, timelineItem, username } from "./helpers.js";

test("the timeline is vertical, and another layout is remembered on this device only", async ({ page, browser }) => {
  const user = username("layout");
  await register(page, user, "Layout");
  await expectSignedIn(page, user);
  const view = page.locator(".timeline-viewport");
  await expect(view).toHaveClass(/timeline-vertical direction-forward base-left/);
  for (const [title, start] of [["Breakfast", -120], ["Lunch", 60]] as const) {
    await page.getByLabel("Event title").fill(title);
    await page.getByLabel("Start time").fill(localInput(start));
    await page.getByRole("button", { name: "Add event" }).click();
    await expect(timelineItem(page, title)).toBeVisible();
  }
  const top = async (title: string) => (await timelineItem(page, title).boundingBox())!.y;
  expect(await top("Lunch")).toBeGreaterThan(await top("Breakfast"));
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expectAccessible(page, `the default layout at ${width}px`);
    if (process.env.PICTURES) {
      await page.locator(".timeline-controls").scrollIntoViewIfNeeded();
      await page.locator(".timeline-viewport").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.PICTURES}/default-${width}.png` });
    }
  }

  // By keyboard, and without telling the server.
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") sent.push(request.url());
  });
  await page.getByRole("button", { name: "New event" }).focus();
  await tabTo(page, "Layout options");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.locator(".timeline-controls-panel select").first()).toBeFocused();
  await page.keyboard.type("Horizontal, future");
  await page.keyboard.press("Tab");
  await page.keyboard.type("top");
  await expect(view).toHaveClass(/timeline-horizontal direction-reverse base-top/);
  expect(sent).toEqual([]);

  await page.reload();
  await expect(view).toHaveClass(/timeline-horizontal direction-reverse base-top/);

  const other = await (await browser.newContext()).newPage();
  await signIn(other, user);
  await expect(other.locator(".timeline-viewport")).toHaveClass(/timeline-vertical/);
  await other.context().close();
});
