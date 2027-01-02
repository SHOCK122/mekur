import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, signIn, username } from "./helpers.js";

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const group = (page: Page) => list(page).getByRole("button", { name: /Did these happen\?/ });
const entries = (page: Page) =>
  list(page).getByRole("list", { name: "Did these happen?" }).locator(".task-list-title").allTextContents();

const pad = (n: number) => String(n).padStart(2, "0");
const noon = new Date();
noon.setHours(12, 0, 0, 0);
function on(days: number, hour: number): string {
  const d = new Date(noon);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(hour)}:00`;
}
const later = (days: number) => {
  const d = new Date(noon);
  d.setDate(d.getDate() + days);
  return d;
};

async function add(page: Page, title: string, start: string, end?: string, weekly = false) {
  const form = page.getByRole("form", { name: "New event" });
  await form.getByLabel("Event title").fill(title);
  await form.getByLabel("Start time").fill(start);
  await form.getByLabel("End time (optional)").fill(end ?? "");
  if (weekly) {
    await form.getByRole("button", { name: /repeat/i }).click();
    await form.getByRole("combobox").first().selectOption("WEEKLY");
  }
  await form.getByRole("button", { name: "Add event" }).click();
  await expect(form.getByLabel("Event title")).toHaveValue("");
}

test("past events: done, rescheduled, dismissed and undone, by keyboard, and on another device", async ({ page, browser }) => {
  // First used two weeks ago, in which nothing was checked off.
  await page.clock.setFixedTime(later(-15));
  const user = username("past");
  await register(page, user, "Past");
  await expectSignedIn(page, user);
  await add(page, "Dinner with a long name, so that it wraps on a phone", on(-3, 19), on(-3, 21));
  await add(page, "Team meeting", on(-15, 9), on(-15, 10), true);
  await add(page, "Concert", on(-5, 20), on(-5, 22));
  await add(page, "Post the letter", on(-2, 9));
  await page.clock.setFixedTime(noon);
  await page.reload();

  await expect(group(page)).toHaveText(/Did these happen\? \(3\)/);
  await expect(list(page).getByText("Concert")).toHaveCount(0);
  await expect(list(page).getByRole("button", { name: "Dismiss Post the letter" })).toBeVisible();
  await group(page).press("Enter");
  await expect.poll(() => entries(page)).toEqual([expect.stringContaining("Team meeting ×3"), expect.stringContaining("Dinner"), "Concert"]);

  for (const [width, text, colors] of [
    [1280, 100, "none"],
    [390, 100, "none"],
    [390, 200, "none"],
    [390, 200, "active"],
  ] as const) {
    await page.setViewportSize({ width, height: process.env.PICTURES ? 3000 : 844 });
    await page.emulateMedia({ forcedColors: colors });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    const at = `${width}px, ${text}% text, forced colours ${colors}`;
    // Right after the window changes, the page can be a few pixels too wide for
    // a moment.
    const measure = () => page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll(".task-list-rows button"));
      return {
        count: buttons.length,
        cut: buttons.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => `${b.textContent}: ${b.scrollWidth} in ${b.clientWidth}`),
        low: buttons.filter((b) => b.getBoundingClientRect().height < 24).map((b) => b.textContent),
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    await expect.poll(measure, at).toEqual({ count: 17, cut: [], low: [], page: 0 });
    await expectAccessible(page, at);
    if (process.env.PICTURES) {
      await page.addStyleTag({ content: ":root{font-family:'Liberation Sans'!important}.task-list-rows{max-height:none!important}" });
      await list(page).screenshot({ path: `${process.env.PICTURES}/past-${width}-${text}-${colors}.png` });
    }
    await list(page).getByRole("button", { name: "Reschedule Team meeting" }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Reschedule Team meeting" });
    await expect(dialog.getByLabel("New start")).toBeFocused();
    await expectAccessible(page, `rescheduling at ${at}`);
    if (process.env.PICTURES) await dialog.screenshot({ path: `${process.env.PICTURES}/reschedule-${width}-${text}-${colors}.png` });
    await page.keyboard.press("Escape");
    await expect(list(page).getByRole("button", { name: "Reschedule Team meeting" })).toBeFocused();
  }

  // One check clears all three.
  await list(page).getByRole("checkbox", { name: "Done: Team meeting" }).press("Space");
  await expect(group(page)).toHaveText(/\(2\)/);
  await expect(list(page).getByRole("checkbox", { name: /^Done: Dinner/ })).toBeFocused();

  // From there, Tab goes to what else can be done with it.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(list(page).getByRole("button", { name: /^Reschedule Dinner/ })).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("New start").fill(on(0, 18));
  await dialog.getByRole("button", { name: "Save" }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(list(page).getByRole("status").first()).toContainText(/Dinner.* is now on /);
  await expect(list(page).getByRole("list", { name: /^Today/ })).toContainText("Dinner");

  await list(page).getByRole("button", { name: "Dismiss Concert" }).press("Enter");
  await expect(group(page)).toHaveCount(0);
  await list(page).getByRole("button", { name: "Undo: Concert" }).press("Enter");
  await expect(list(page).getByRole("button", { name: /Concert$/ }).first()).toBeFocused();
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/events/") && r.ok());
  await list(page).getByRole("button", { name: "Dismiss Concert" }).press("Enter");
  await saved;

  const other = await (await browser.newContext()).newPage();
  await other.clock.setFixedTime(noon);
  await signIn(other, user);
  await expect(list(other).getByRole("button", { name: "Dismiss Post the letter" })).toBeVisible();
  await expect(group(other)).toHaveCount(0);
  await other.context().close();
});
