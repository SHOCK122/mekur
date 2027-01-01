import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectFits, expectSignedIn, PASSWORD, register, timelineItem, username } from "./helpers.js";

/** Noon, so that nothing here is near midnight. */
async function atNoon(page: Page) {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  await page.clock.install({ time: noon });
}
function on(hour: number, daysAgo = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(hour)}:00:00`;
}
const form = (page: Page) => page.getByRole("form", { name: "New event" });
async function add(page: Page, title: string, hour?: number) {
  await form(page).getByLabel("Event title").fill(title);
  if (hour === undefined) await form(page).getByRole("checkbox", { name: /^No time/ }).check();
  else await form(page).getByLabel("Start time").fill(on(hour));
  await form(page).getByRole("button", { name: /^Add (event|goal)/ }).click();
  await expect(form(page).getByLabel("Event title")).toHaveValue("");
}
const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const box = (page: Page, title: string) => list(page).getByRole("checkbox", { name: `Done: ${title}` });
const doneToggle = (page: Page) => list(page).getByRole("button", { name: /^Done \(/ });

async function setUp(page: Page, name: string) {
  await atNoon(page);
  const user = username(name);
  await register(page, user, "Checks");
  await expectSignedIn(page, user);
  await add(page, "Pills", 9);
  await add(page, "Dentist", 14);
  await add(page, "Learn Spanish");
  await expect(box(page, "Learn Spanish")).toBeVisible();
  return user;
}

test("checking off by keyboard, undoing, and another device seeing it", async ({ page, browser }) => {
  const user = await setUp(page, "check");
  await box(page, "Pills").focus();
  await page.keyboard.press("Space");
  await expect(box(page, "Dentist")).toBeFocused();
  await expect(list(page).getByRole("status")).toHaveText("“Pills” is done.");
  await expect(timelineItem(page, "Done: Pills")).toContainText("✓");
  await expectAccessible(page, "something done");

  // Tab goes past the row's own buttons and the Done section to Undo.
  for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
  await expect(list(page).getByRole("button", { name: "Undo: Pills" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(list(page).getByRole("button", { name: /^(?!Arrange ).*Pills$/ })).toBeFocused();
  await expect(timelineItem(page, "Pills")).not.toContainText("✓");

  // Without a connection it counts too, and is saved once there is one.
  await page.route("**/api/**", (route) => route.abort());
  await box(page, "Learn Spanish").press("Space");
  await expect(doneToggle(page)).toHaveText(/Done \(1\)/);
  await page.unroute("**/api/**");
  const put = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/events/") && r.ok());
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await put;

  const other = await browser.newContext();
  const second = await other.newPage();
  await second.goto(page.url());
  await second.getByLabel("Username").fill(user);
  await second.getByLabel("Password").fill(PASSWORD);
  await second.getByRole("button", { name: "Sign in" }).click();
  await expectSignedIn(second, user);
  await doneToggle(second).click();
  await expect(box(second, "Learn Spanish")).toBeChecked();
  await box(second, "Learn Spanish").press("Space");
  await expect(doneToggle(second)).toHaveCount(0);
  await expect(list(second).getByRole("list", { name: "Goals" })).toContainText("Learn Spanish");
  await other.close();
});

test("done things fit a phone, large text and forced colours", async ({ page }) => {
  await setUp(page, "checksize");
  await add(page, "Read everything by the Donaudampfschifffahrtsgesellschaftskapitän");
  for (const title of ["Pills", "Learn Spanish"]) await box(page, title).click();
  await doneToggle(page).click();
  for (const [width, text, colors] of [
    [320, 100, "none"],
    [390, 100, "none"],
    [390, 200, "none"],
    [390, 200, "active"],
    [1280, 100, "none"],
    [1280, 100, "active"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ forcedColors: colors });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    await expectFits(page, `${width}px, ${text}% text`);
    const at = `${width}px, ${text}% text, forced colours ${colors}`;
    await box(page, "Dentist").scrollIntoViewIfNeeded();
    const m = await page.evaluate(() => {
      const all = (selector: string) => Array.from(document.querySelectorAll(`.task-list ${selector}`));
      const targets = [...all("label"), ...all("button")].map((e) => e.getBoundingClientRect());
      return {
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cut: all("button").some((b) => b.scrollWidth > b.clientWidth),
        smallest: Math.min(...targets.flatMap((r) => [r.width, r.height])),
      };
    });
    expect(m.page, `the page scrolls sideways at ${at}`).toBeLessThanOrEqual(0);
    expect(m.cut, `text is cut off at ${at}`).toBe(false);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/check-${width}-${text}-${colors}.png` });
    expect(m.smallest, at).toBeGreaterThanOrEqual(24);
    await expectAccessible(page, at);
  }
});

test("of something that repeats, one day is checked off, and it stays so when the series moves", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await atNoon(page);
  const user = username("checkdaily");
  await register(page, user, "Daily");
  await expectSignedIn(page, user);
  await form(page).getByLabel("Event title").fill("Breakfast");
  await form(page).getByLabel("Start time").fill(on(8, 2));
  await form(page).getByRole("button", { name: /repeat/i }).click();
  await form(page).getByRole("button", { name: /^Add / }).click();
  await box(page, "Breakfast").focus();
  await page.keyboard.press("Space");
  await expect(list(page).getByText("Nothing left today.")).toBeVisible();
  await doneToggle(page).click();

  // Later that day, from its details.
  await list(page).getByRole("list", { name: "Done" }).getByRole("button").click();
  const dialog = page.getByRole("dialog", { name: "Edit Breakfast" });
  await expect(dialog.getByRole("checkbox", { name: /^Done on / })).toBeChecked();
  await expectAccessible(page, "the details of an occurrence");
  await dialog.getByLabel("Starts").fill(on(10, 2));
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(list(page).getByRole("button", { name: /10:00.*Breakfast$/ })).toBeFocused();
  await expect(box(page, "Breakfast")).toBeChecked();

  // Some days of it: only today's is marked, though the name is on another.
  await page.setViewportSize({ width: 1280, height: 844 });
  for (let i = 0; i < 40 && (await page.locator(".event-modal").count()) < 4; i++) {
    await page.getByRole("button", { name: "Zoom out" }).click();
  }
  await expect(page.locator(".event-modal-done")).toHaveCount(1);
  await expect(page.locator(".event-modal-done .done-mark-alone")).toBeVisible();
  await expect(timelineItem(page, "Breakfast")).not.toContainText("✓");
  if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/repeat-1280.png` });
  for (const colors of ["none", "active"] as const) {
    await page.emulateMedia({ forcedColors: colors });
    await expectAccessible(page, `some days, forced colours ${colors}`);
  }

  // Tomorrow it is there again.
  await page.clock.setFixedTime(new Date(Date.now() + 86_400_000));
  await expect(box(page, "Breakfast")).not.toBeChecked({ timeout: 15_000 });
});

test("what wasn't done stays on the list, and one check clears a count", async ({ page }) => {
  await atNoon(page);
  const user = username("checkcarry");
  await register(page, user, "Carry");
  await expectSignedIn(page, user);
  await add(page, "Dentist", 14);
  await form(page).getByLabel("End time (optional)").fill(on(17));
  await add(page, "Party with a long name, so that it wraps", 16);
  await form(page).getByRole("button", { name: /repeat/i }).click();
  await add(page, "Breakfast with porridge, berries and tea", 8);
  await expect(box(page, "Dentist")).toBeVisible();

  const inTwoDays = new Date(Date.now() + 2 * 86_400_000);
  inTwoDays.setHours(12, 0, 0, 0);
  await page.clock.setFixedTime(inTwoDays);
  await page.reload();
  const breakfast = list(page).getByRole("button", { name: /Breakfast.*3 not done$/ });
  await expect(breakfast).toContainText("×3");
  await expect(box(page, "Dentist")).toBeVisible();
  await expect(list(page).getByText("1 past event not done")).toBeVisible();

  for (const [width, text, colors] of [
    [320, 100, "none"],
    [390, 200, "none"],
    [390, 200, "active"],
    [390, 100, "none"],
    [1280, 100, "none"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ forcedColors: colors });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    await expectFits(page, `${width}px, ${text}% text`);
    const at = `${width}px, ${text}% text, forced colours ${colors}`;
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(wide, `the page scrolls sideways at ${at}`).toBeLessThanOrEqual(0);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/carry-${width}-${text}-${colors}.png` });
    await expectAccessible(page, at);
  }

  await list(page).getByRole("checkbox", { name: /Breakfast/ }).focus();
  await page.keyboard.press("Space");
  await expect(breakfast).toHaveCount(0);
  await expect(list(page).getByRole("checkbox")).toHaveCount(1);
  await list(page).getByRole("button", { name: /^Undo: Breakfast/ }).click();
  await expect(breakfast).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Space");

  // Another device agrees, and tomorrow it counts from one.
  await page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/events/") && r.ok());
  await page.clock.setFixedTime(new Date(inTwoDays.getTime() + 86_400_000));
  await page.reload();
  await expect(list(page).getByRole("button", { name: /^(?!Arrange ).*Breakfast/ })).not.toContainText("×");
});
