import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, username } from "./helpers.js";

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const form = (page: Page) => page.getByRole("form", { name: "New event" });
const row = (page: Page, title: string) => list(page).getByRole("button", { name: new RegExp(`^(?!Arrange ).*${title}`) });
const titles = async (page: Page, part: string | RegExp) =>
  (await list(page).getByRole("list", { name: part }).locator(".task-list-title").allTextContents()).map((t) =>
    t.replace(/^Important: ★/, "").replace(/, .* not done$/, "")
  );

const pad = (n: number) => String(n).padStart(2, "0");
function dayFrom(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Noon, so that nothing here is near midnight. */
async function atNoon(page: Page) {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  await page.clock.install({ time: noon });
}

async function add(page: Page, title: string, { start, due, time, important, daily }: { start?: string; due?: string; time?: string; important?: boolean; daily?: boolean }) {
  await form(page).getByLabel("Event title").fill(title);
  await form(page).getByRole("checkbox", { name: /^No time/ }).setChecked(!start);
  if (start) await form(page).getByLabel("Start time").fill(start);
  if (daily) await form(page).getByRole("button", { name: /repeat/i }).click();
  if (due) {
    const fold = form(page).getByRole("button", { name: /^Deadline/ });
    if ((await fold.getAttribute("aria-expanded")) === "false") await fold.click();
    await form(page).getByLabel("Due date").fill(due);
    if (time) await form(page).getByLabel("Due time (optional)").fill(time);
  }
  await form(page).getByRole("button", { name: /^Add (goal|event)$/ }).click();
  await expect(form(page).getByLabel("Event title")).toHaveValue("");
  if (!important) return;
  // Only in the details.
  await row(page, title).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: "Mark as important" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
}

async function addAll(page: Page) {
  await add(page, "Read a book", {});
  await add(page, "Lunch", { start: `${dayFrom(0)}T12:30` });
  await add(page, "Tax return", { due: dayFrom(40) });
  await add(page, "Library books", { due: dayFrom(5) });
  await add(page, "Paper", { due: dayFrom(1) });
  await add(page, "Call the bank", { due: dayFrom(0), time: "12:02" });
  await add(page, "Birthday card", { due: dayFrom(-2) });
  await add(page, "Dentist", { start: `${dayFrom(0)}T16:00`, important: true });
  await expect(row(page, "Dentist")).toBeVisible();
}

test("the most urgent are first, and nothing moves while the list is used", async ({ page }) => {
  await atNoon(page);
  const user = username("urgent");
  await register(page, user, "Urgent");
  await expectSignedIn(page, user);
  await addAll(page);
  await expect.poll(() => titles(page, /^Today/)).toEqual(["Birthday card", "Call the bank", "Paper", "Dentist", "Lunch"]);
  expect(await titles(page, "Goals")).toEqual(["Library books", "Tax return", "Read a book"]);
  await expect(row(page, "Birthday card")).toContainText("Overdue: ");
  await expect(row(page, "Dentist")).toHaveAccessibleName(/Important: ?Dentist/);

  // By keyboard: make lunch due today. It rises once the panel is closed,
  // with the focus.
  await row(page, "Lunch").focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Deadline/ }).press("Enter");
  await dialog.getByLabel("Due date").fill(dayFrom(0));
  await dialog.getByRole("button", { name: "Save" }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => titles(page, /^Today/)).toEqual(["Birthday card", "Call the bank", "Lunch", "Paper", "Dentist"]);
  await expect(row(page, "Lunch")).toBeFocused();

  // The bank becomes overdue, which would put it first. Not while the list
  // is used.
  await page.keyboard.press("ArrowDown");
  const focused = () => page.evaluate(() => document.activeElement?.closest("li")?.textContent);
  const before = await focused();
  const was = await titles(page, /^Today/);
  for (let i = 0; i < 3; i++) {
    await page.clock.runFor(45_000);
    await page.keyboard.press(i % 2 ? "ArrowDown" : "ArrowUp");
  }
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "Call the bank")).toContainText("Overdue: ");
  expect(await titles(page, /^Today/)).toEqual(was);
  expect(await focused()).toBe(before);
  // Going elsewhere puts it in order.
  await form(page).getByLabel("Event title").focus();
  await expect.poll(() => titles(page, /^Today/)).toEqual(["Call the bank", "Birthday card", "Lunch", "Paper", "Dentist"]);
  await expect(form(page).getByLabel("Event title")).toBeFocused();
});

test("each step can be told apart and read, on a phone, with large text and in forced colours", async ({ page }) => {
  // First used some days ago, so that there is something to have missed.
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  await page.clock.setFixedTime(new Date(noon.getTime() - 6 * 86_400_000));
  const user = username("urgentlook");
  await register(page, user, "Looks");
  await expectSignedIn(page, user);
  for (const [title, hour, daysAgo] of [["Pills", "08", 5], ["Breakfast", "09", 2], ["Walk", "07", 1]] as const) {
    await add(page, title, { start: `${dayFrom(-daysAgo)}T${hour}:00`, daily: true });
  }
  await page.clock.setFixedTime(noon);
  await page.reload();
  await addAll(page);
  // Something due soon that is folded away: its item says so.
  await add(page, "Trip", {});
  await add(page, "Book the train", { due: dayFrom(1) });
  await list(page).getByRole("button", { name: "Arrange Book the train" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Put under").selectOption({ label: "Trip" });
  await dialog.getByRole("button", { name: "Put under" }).click();
  await dialog.getByRole("button", { name: "Close" }).click();
  await list(page).getByRole("button", { name: "1 under Trip" }).click();
  await expect(list(page).getByRole("button", { name: /^Trip/ })).toHaveAccessibleName(/^Trip ?, ?Book the train: by tomorrow$/);
  await expect
    .poll(() => titles(page, /^Today/))
    .toEqual(["Birthday card", "Call the bank", "Paper", "Trip", "Dentist", "Pills ×6", "Breakfast ×3", "Walk ×2", "Lunch"]);
  for (const [width, text, colors] of [
    [1280, 100, "none"],
    [390, 100, "none"],
    [390, 200, "none"],
    [390, 200, "active"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ forcedColors: colors });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    const at = `${width}px, ${text}% text, forced colours ${colors}`;
    const m = await page.evaluate(() => {
      const rows = document.querySelector(".task-list-rows")!;
      const mark = document.querySelector(".overdue-mark")!.getBoundingClientRect();
      return {
        cut: Array.from(rows.querySelectorAll("button")).some((b) => b.scrollWidth > b.clientWidth + 1),
        sideways: rows.scrollWidth - rows.clientWidth,
        mark: Math.min(mark.width, mark.height),
        lines: Array.from(rows.querySelectorAll(".row-today, .row-overdue")).map((r) => getComputedStyle(r, "::before").borderInlineStartWidth),
      };
    });
    expect(m.cut, at).toBe(false);
    expect(m.sideways, at).toBeLessThanOrEqual(0);
    expect(m.mark, at).toBeGreaterThan(8);
    expect(m.lines, at).toEqual(["4px", "4px"]);
    await expectAccessible(page, at);
    // The system's font in the container has no bold.
    if (process.env.PICTURES) await page.addStyleTag({ content: ":root{font-family:'Liberation Sans'!important}.task-list-rows{max-height:none!important}" });
    // All of it in view: a picture of more than that loses the forced colours.
    if (process.env.PICTURES) await page.setViewportSize({ width, height: 3000 });
    if (process.env.PICTURES) await list(page).screenshot({ path: `${process.env.PICTURES}/urgency-${width}-${text}-${colors}.png` });
  }
});
