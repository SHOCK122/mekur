import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectFits, expectSignedIn, register, signIn, username } from "./helpers.js";

const goals = (page: Page) => page.getByRole("region", { name: /^Today/ }).getByRole("list", { name: "Goals" });
const goal = (page: Page, title: string) => goals(page).getByRole("button", { name: new RegExp(`^(?!Arrange ).*${title}`) });
const form = (page: Page) => page.getByRole("form", { name: "New event" });
const manager = (page: Page) => page.getByRole("dialog", { name: "Your tags" });

async function add(page: Page, title: string, tags: string[], made: string[] = []) {
  await form(page).getByLabel("Event title").fill(title);
  await form(page).getByRole("checkbox", { name: /^No time/ }).press("Space");
  const unfold = form(page).getByRole("button", { name: /^Tags/ });
  if ((await unfold.getAttribute("aria-expanded")) === "false") await unfold.press("Enter");
  for (const tag of tags) await form(page).getByRole("checkbox", { name: tag, exact: true }).press("Space");
  for (const tag of made) {
    await form(page).getByLabel("New tag").fill(tag);
    await form(page).getByLabel("New tag").press("Enter");
    await expect(form(page).getByRole("checkbox", { name: tag, exact: true })).toBeChecked();
  }
  await form(page).getByRole("button", { name: "Add goal" }).press("Enter");
  await expect(form(page).getByLabel("Event title")).toHaveValue("");
}

test("tags: made, given, renamed and deleted, by keyboard", async ({ page, browser }) => {
  const user = username("tags");
  await register(page, user, "Tags");
  await expectSignedIn(page, user);
  await add(page, "Swim", ["life"], ["Gym"]);
  await add(page, "Report", ["work"]);
  await expect(goal(page, "Swim").locator(".tag")).toHaveText([/life/, /Gym/]);
  await expectAccessible(page, "tags in the list and the form");

  await goal(page, "Report").press("Enter");
  const panel = page.getByRole("dialog", { name: "Edit Report" });
  await expect(panel.getByRole("button", { name: "Tags: work" })).toBeVisible();
  await expectAccessible(page, "folded tags in the panel");
  await panel.getByRole("button", { name: "Tags: work" }).press("Enter");
  await expect(panel.getByRole("checkbox", { name: "work", exact: true })).toBeChecked();
  await panel.getByRole("checkbox", { name: "life", exact: true }).press("Space");
  await expectAccessible(page, "tags in the panel");
  await panel.getByRole("button", { name: "Save" }).press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(goal(page, "Report").locator(".tag")).toHaveText([/work/, /life/]);

  await page.getByRole("button", { name: "Manage tags" }).press("Enter");
  await manager(page).getByRole("button", { name: "Rename life" }).press("Enter");
  await expectAccessible(page, "renaming a tag");
  await page.keyboard.type("home");
  await page.keyboard.press("Enter");
  await expect(manager(page).getByRole("button", { name: "Rename home" })).toBeFocused();
  await manager(page).getByRole("button", { name: "Delete work" }).press("Enter");
  await expect(manager(page).getByText(/^Delete “work”\? 1 item has it\./)).toBeVisible();
  await expectAccessible(page, "deleting a tag");
  await manager(page).getByRole("button", { name: "Delete tag" }).press("Enter");
  await expect(manager(page).getByRole("status")).toHaveText("Tag “work” deleted.");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Manage tags" })).toBeFocused();
  await expect(goal(page, "Report").locator(".tag")).toHaveText([/home/]);

  // Another device has the same, and not the deleted default.
  const other = await (await browser.newContext()).newPage();
  await signIn(other, user);
  await expect(goal(other, "Swim").locator(".tag")).toHaveText([/home/, /Gym/]);
  await form(other).getByRole("button", { name: /^Tags/ }).click();
  await expect(form(other).locator(".tag-choices label")).toHaveText(["home", "birthdays", "Gym"]);
  await other.context().close();
});

test("tags fit a phone, large text and forced colours", async ({ page }) => {
  const user = username("tagsize");
  await register(page, user, "Sizes");
  await expectSignedIn(page, user);
  await add(page, "Swim", ["work", "life", "birthdays"], ["Donaudampfschifffahrtsgesellschaftskapitä", "Gym"].map((n) => n.slice(0, 40)));

  for (const [width, text, colors] of [
    [1280, 100, "none"],
    [390, 100, "none"],
    [390, 200, "none"],
    [390, 200, "active"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ forcedColors: colors });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    await expectFits(page, `${width}px, ${text}% text`);
    const at = `${width}px, ${text}% text, forced colours ${colors}`;
    const check = async (what: string, selector: string) => {
      const m = await page.evaluate((s) => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cut: Array.from(document.querySelectorAll(s)).filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className),
        low: Array.from(document.querySelectorAll(".tag-choices label, .tag-manager button, .repeat-toggle")).some((e) => e.getBoundingClientRect().height < 24),
      }), selector);
      expect(m, `${what} at ${at}`).toEqual({ page: 0, cut: [], low: false });
      await expectAccessible(page, `${what} at ${at}`);
      if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/tags-${what}-${width}-${text}-${colors}.png`, fullPage: what === "page" });
    };
    await goals(page).scrollIntoViewIfNeeded();
    await check("page", ".task-list button, .tag, .tag-picker, .tag-choices");
    await page.getByRole("button", { name: "Manage tags" }).click();
    await manager(page).getByRole("button", { name: "Rename Gym" }).click();
    await check("manager", ".modal-dialog, .tag-manager li");
    await page.keyboard.press("Escape");
    await goal(page, "Swim").click();
    const panel = page.getByRole("dialog", { name: "Edit Swim" });
    await check("folded", ".edit-panel, .edit-panel .repeat-toggle");
    await panel.getByRole("button", { name: /^Tags/ }).click();
    await panel.getByLabel("New tag").scrollIntoViewIfNeeded();
    await check("panel", ".edit-panel, .edit-panel .tag-picker");
    await panel.getByRole("button", { name: "Cancel" }).click();
    await expect(panel).toHaveCount(0);
  }
});

test("showing and hiding tags, by keyboard", async ({ page }) => {
  const user = username("taghide");
  await register(page, user, "Hides");
  await expectSignedIn(page, user);
  await add(page, "Report", ["work"]);
  await add(page, "Swim", ["life"], ["Gym"]);
  await add(page, "Loose", []);
  const filter = page.getByRole("group", { name: "Show" });
  const rows = goals(page).getByRole("listitem");

  await filter.getByRole("checkbox", { name: "work" }).press("Space");
  await expect(rows).toHaveText([/Swim/, /Loose/]);
  await expect(page.getByText("1 item is hidden by this.")).toBeVisible();
  await filter.getByRole("button", { name: "Only work" }).press("Enter");
  await expect(rows).toHaveText([/Report/]);
  await page.reload();
  await expect(rows).toHaveText([/Report/]);

  await add(page, "Run", ["life"]);
  await expect(page.getByText("Added to your goals, but hidden by its tags")).toBeVisible();
  await page.getByRole("button", { name: "Show", exact: true }).press("Enter");
  await expect(goal(page, "Run")).toBeFocused();
  await expect(rows).toHaveText([/Report/, /Swim/, /Run/]);

  for (const [width, text, colors] of [
    [1280, 100, "none"],
    [390, 100, "none"],
    [390, 200, "none"],
    [390, 200, "active"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ forcedColors: colors });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    await expectFits(page, `${width}px, ${text}% text`);
    await filter.scrollIntoViewIfNeeded();
    const m = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cut: Array.from(document.querySelectorAll(".tag-bar, .tag-bar fieldset")).some((e) => e.scrollWidth > e.clientWidth + 1),
      small: Array.from(document.querySelectorAll(".tag-bar label, .tag-bar button")).some((e) => {
        const { width: w, height: h } = e.getBoundingClientRect();
        return w < 24 || h < 24;
      }),
    }));
    const at = `showing tags at ${width}px, ${text}% text, forced colours ${colors}`;
    expect(m, at).toEqual({ page: 0, cut: false, small: false });
    await expectAccessible(page, at);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/show-${width}-${text}-${colors}.png` });
  }

  await page.getByRole("button", { name: "Show all" }).press("Enter");
  await expect(rows).toHaveCount(4);
  await expect(filter.getByRole("checkbox", { name: "work" })).toBeFocused();
});
