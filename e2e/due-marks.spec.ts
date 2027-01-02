import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, username } from "./helpers.js";

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const form = (page: Page) => page.getByRole("form", { name: "New event" });
const timeline = (page: Page) => page.getByRole("region", { name: "Timeline" });
const marks = (page: Page) => page.locator(".due-end");

// A Monday.
const noon = new Date(2027, 2, 8, 12);
const pad = (n: number) => String(n).padStart(2, "0");
function on(days: number, hour: number): string {
  const d = new Date(2027, 2, 8 + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(hour)}:00`;
}

interface Item {
  title: string;
  start: string;
  end?: string;
  weekly?: boolean;
  days?: number;
  date?: string;
  time?: string;
}

async function add(page: Page, { title, start, end, weekly, days, date, time }: Item) {
  await form(page).getByLabel("Event title").fill(title);
  await form(page).getByLabel("Start time").fill(start);
  await form(page).getByLabel("End time (optional)").fill(end ?? "");
  if (weekly) {
    await form(page).getByRole("button", { name: /repeat/i }).click();
    await form(page).getByRole("combobox").first().selectOption("WEEKLY");
  }
  if (days !== undefined || date) {
    const part = form(page).getByRole("button", { name: /^Deadline/ });
    if ((await part.getAttribute("aria-expanded")) === "false") await part.press("Enter");
    if (date) await form(page).getByLabel("Due date").fill(date);
    else await form(page).getByLabel("Due, in days after it starts").fill(String(days));
    if (time) await form(page).getByLabel("Due time (optional)").fill(time);
  }
  await form(page).getByRole("button", { name: "Add event" }).press("Enter");
  await expect(form(page).getByLabel("Event title")).toHaveValue("");
}

async function layout(page: Page, value: string) {
  const options = page.getByRole("button", { name: /layout options$/i });
  if ((await options.getAttribute("aria-expanded")) === "false") await options.click();
  await page.locator(".timeline-controls-panel select").first().selectOption(value);
}

const picture = async (page: Page, name: string) => {
  if (!process.env.PICTURES) return;
  await page.addStyleTag({ content: ":root{font-family:'Liberation Sans'!important}" });
  await page.locator(".timeline-frame").screenshot({ path: `${process.env.PICTURES}/due-${name}.png` });
};

test("due marks of what repeats and what doesn't, in every layout", async ({ page }) => {
  await page.clock.setFixedTime(noon);
  const user = username("due");
  await register(page, user, "Due");
  await expectSignedIn(page, user);

  await add(page, { title: "Water the plants", start: on(0, 9), weekly: true, days: 2, time: "17:00" });
  await expect(list(page).getByRole("button", { name: /Water the plants/ }).first()).toContainText(/by Wed/);
  // A week, more or less.
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(marks(page)).toHaveCount(1);
  const name = timeline(page).getByRole("button", { name: /^Water the plants ?, due by Wed/ });
  await expect(name).toBeVisible();

  const layouts = ["horizontal:forward", "horizontal:reverse", "vertical:forward", "vertical:reverse"];
  for (const value of layouts) {
    await layout(page, value);
    await expect(marks(page)).toHaveCount(1);
    await picture(page, `quiet-${value.replace(":", "-")}`);
  }

  await add(page, { title: "Tax form", start: on(0, 14), end: on(0, 16), date: on(3, 0).slice(0, 10) });
  await add(page, { title: "Report", start: on(-1, 10), end: on(1, 10), weekly: true, days: 4 });
  await add(page, { title: "Call the bank", start: on(1, 8), date: on(1, 0).slice(0, 10), time: "20:00" });
  await add(page, { title: "Book the venue", start: on(-3, 9), date: on(2, 0).slice(0, 10) });
  await add(page, { title: "Swimming", start: on(2, 18), end: on(2, 20), weekly: true });
  for (const value of layouts) {
    await layout(page, value);
    await expect(marks(page).first()).toBeVisible();
    await expectAccessible(page, `due marks, ${value}`);
    await picture(page, `busy-${value.replace(":", "-")}`);
  }

  // On a phone, with large text and in forced colours.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [text, colors] of [[100, "none"], [200, "none"], [200, "active"]] as const) {
    await page.emulateMedia({ forcedColors: colors });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    for (const value of ["horizontal:forward", "vertical:forward"]) {
      const at = `${text}% text, forced colours ${colors}, ${value}`;
      await layout(page, value);
      await expect(marks(page).first()).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), at).toBe(0);
      await expectAccessible(page, at);
      await picture(page, `phone-${text}-${colors}-${value.replace(":", "-")}`);
    }
  }
});

test("a deadline goes with its occurrence, and shows when the start isn't in view", async ({ page }) => {
  await page.clock.setFixedTime(noon);
  const user = username("duemove");
  await register(page, user, "Due");
  await expectSignedIn(page, user);
  await layout(page, "horizontal:forward");
  await add(page, { title: "Water the plants", start: on(0, 9), weekly: true, days: 2, time: "17:00" });
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom out" }).click();
  const name = timeline(page).getByRole("button", { name: /^Water the plants/ });
  await expect(name).toHaveAccessibleName(/due by Wed, Mar 10, 5:00/);
  const before = (await marks(page).boundingBox())!.x;

  // By keyboard, to another day.
  await name.focus();
  for (let i = 0; i < 40 && !/due by Thu/.test((await name.innerText()).replace(/\s+/g, " ")); i++) await page.keyboard.press("ArrowRight");
  await expect(name).toHaveAccessibleName(/due by Thu, Mar 11, 5:00/);
  await expect.poll(async () => (await marks(page).boundingBox())!.x).toBeGreaterThan(before + 20);
  await page.getByRole("button", { name: /^Undo/ }).first().click();
  await expect(name).toHaveAccessibleName(/due by Wed, Mar 10, 5:00/);

  // On to where only the deadline is in view.
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Move forward in time" }).click();
  await expect(marks(page)).toHaveCount(1);
  await expect(name).toHaveAccessibleName(/due by Wed, Mar 10/);
  await expectAccessible(page, "only the deadline in view");
  await picture(page, "only-deadline");

  // The mark opens what it belongs to, which can be changed there.
  await marks(page).click();
  const panel = page.getByRole("dialog");
  await panel.getByRole("button", { name: /^Deadline: 2 days after, by 5:00/ }).press("Enter");
  await panel.getByLabel("Due, in days after it starts").fill("3");
  await expect(panel.getByText(/Mon, Mar 8, due Thu, Mar 11, 5:00/)).toBeVisible();
  await expectAccessible(page, "the deadline of something that repeats");
  await panel.getByRole("button", { name: "Save" }).press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(name).toHaveAccessibleName(/due by Thu, Mar 11/);
});
