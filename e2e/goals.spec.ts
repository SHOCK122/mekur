import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectFits, expectSignedIn, register, timelineItem, username } from "./helpers.js";

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const goals = (page: Page) => list(page).getByRole("list", { name: "Goals" });
const goal = (page: Page, title: string) => goals(page).getByRole("button", { name: new RegExp(`^(?!Arrange ).*${title}`) });
const form = (page: Page) => page.getByRole("form", { name: "New event" });

async function addGoal(page: Page, title: string) {
  await form(page).getByLabel("Event title").fill(title);
  await form(page).getByRole("checkbox", { name: /^No time/ }).press("Space");
  await form(page).getByRole("button", { name: "Add goal" }).press("Enter");
  await expect(form(page).getByLabel("Event title")).toHaveValue("");
}

test("a goal: added, given a time, and made a goal again, by keyboard", async ({ page }) => {
  const user = username("goals");
  await register(page, user, "Goals");
  await expectSignedIn(page, user);

  await addGoal(page, "Learn Spanish");
  await expect(form(page).getByText("Added to your goals")).toBeVisible();
  await expect(list(page)).toContainText("Nothing on today.");
  await expectAccessible(page, "a goal in the list");
  await form(page).getByRole("button", { name: "Show" }).press("Enter");
  await expect(goal(page, "Learn Spanish")).toBeFocused();
  await expect(timelineItem(page, "Learn Spanish")).toHaveCount(0);

  // It is stored: a reload finds it again.
  await page.reload();
  await goal(page, "Learn Spanish").press("Enter");
  const dialog = page.getByRole("dialog", { name: "Edit Learn Spanish" });
  const noTime = dialog.getByRole("checkbox", { name: /^No time/ });
  await expect(noTime).toBeChecked();
  await noTime.press("Space");
  await expect(dialog.getByRole("status").first()).toHaveText("Saving puts it on the timeline.");
  await expect(dialog.getByLabel("Starts")).not.toHaveValue("");
  await expectAccessible(page, "giving a goal a time");
  await dialog.getByRole("button", { name: "Save" }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(form(page).getByText(/^Now on the timeline, /)).toBeVisible();
  await expect(timelineItem(page, "Learn Spanish")).toBeVisible();
  await expect(goals(page)).toHaveCount(0);

  await list(page).getByRole("button", { name: /^(?!Arrange ).*Learn Spanish/ }).press("Enter");
  await noTime.press("Space");
  await expect(dialog.getByRole("status").first()).toHaveText("Saving removes its start.");
  await dialog.getByRole("button", { name: "Save" }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(goal(page, "Learn Spanish")).toBeFocused();
  await expect(timelineItem(page, "Learn Spanish")).toHaveCount(0);
});

test("goals fit a phone, large text and forced colours", async ({ page }) => {
  const user = username("goalsize");
  await register(page, user, "Sizes");
  await expectSignedIn(page, user);
  await form(page).getByLabel("Event title").fill("Dentist");
  await form(page).getByRole("button", { name: "Add event" }).click();
  await expect(list(page).getByRole("button", { name: /, Dentist/ })).toBeVisible();
  await addGoal(page, "Learn Spanish");
  await addGoal(page, "Read everything by the Donaudampfschifffahrtsgesellschaftskapitän");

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
    const box = form(page).getByRole("checkbox", { name: /^No time/ });
    await box.check();
    const m = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cut: Array.from(document.querySelectorAll(".task-list button, .task-list h3")).some((b) => b.scrollWidth > b.clientWidth),
      lowest: Math.min(...Array.from(document.querySelectorAll(".task-list li button")).map((b) => b.getBoundingClientRect().height)),
      label: document.querySelector(".event-form .checkbox-label")!.getBoundingClientRect().height,
    }));
    expect(m.page, `the page scrolls sideways at ${at}`).toBeLessThanOrEqual(0);
    expect(m.cut, `text is cut off at ${at}`).toBe(false);
    expect(m.lowest, at).toBeGreaterThanOrEqual(24);
    expect(m.label, at).toBeGreaterThanOrEqual(24);
    await expectAccessible(page, at);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/goals-${width}-${text}-${colors}.png`, fullPage: true });
    await box.uncheck();
  }
});

test("making an event a goal on a phone leaves its row, which has the focus, in view", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const user = username("goalphone");
  await register(page, user, "Phone");
  await expectSignedIn(page, user);
  await form(page).getByLabel("Event title").fill("Dentist");
  await form(page).getByRole("button", { name: "Add event" }).click();
  await list(page).getByRole("button", { name: /, Dentist/ }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Dentist" });
  await dialog.getByRole("checkbox", { name: /^No time/ }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(form(page).getByText("Now one of your goals")).toBeAttached();
  await expect(goal(page, "Dentist")).toBeFocused();
  await expect(goal(page, "Dentist")).toBeInViewport({ ratio: 0.9 });
});
