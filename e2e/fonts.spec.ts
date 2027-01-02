import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectFits, localInput, register, timelineItem, username } from "./helpers.js";

/** The app uses the font of the system, so widths and heights differ between
 * computers. These two exist on each: one is low, the other wide. */
const FONTS = ["serif", "monospace"];
/** Width of the window, and of the text in percent. */
const SIZES = [
  [320, 100],
  [320, 200],
  [390, 200],
  [1280, 100],
] as const;

async function check(page: Page, what: string) {
  await expectAccessible(page, what);
  const wide = await page.evaluate(() => {
    const page = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const dialog = document.querySelector("dialog[open], [role=dialog]");
    return [page, dialog ? dialog.scrollWidth - dialog.clientWidth : 0];
  });
  expect(wide, `scrolls sideways: ${what}`).toEqual([0, 0]);
}

for (const font of FONTS) {
  test(`with a ${font} font, targets are large enough and nothing is too wide`, async ({ page }) => {
    await register(page, username(`font${font}`), "Fonts");
    await page.getByLabel("Event title").fill("Dentist");
    await page.getByLabel("Start time").fill(localInput(30));
    await page.getByRole("button", { name: /^Repeat/ }).click();
    await page.getByRole("button", { name: "Add event" }).click();
    const item = timelineItem(page, "Dentist").first();
    await expect(item).toBeVisible();
    await page.addStyleTag({ content: `* { font-family: ${font} !important; }` });

    for (const [width, text] of SIZES) {
      const at = `${font}, ${width}px, ${text}% text`;
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
      await expectFits(page, `${width}px, ${text}% text`);
      await check(page, `the page, ${at}`);
      await item.press("Enter");
      const panel = page.getByRole("dialog", { name: "Edit Dentist" });
      await expect(panel.getByRole("radio", { name: "Every occurrence" })).toBeVisible();
      await check(page, `the edit panel, ${at}`);
      await panel.getByRole("button", { name: "Share" }).click();
      await expect(page.getByRole("dialog", { name: "Share Dentist" })).toBeVisible();
      await check(page, `the share panel, ${at}`);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  });
}
