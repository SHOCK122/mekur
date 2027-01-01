import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectFits, expectSignedIn, register, signIn, username } from "./helpers.js";

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const under = (page: Page, title: string) =>
  list(page).getByRole("list", { name: `Under ${title}` }).locator(":scope > li > .task-list-row .task-list-title");

async function add(page: Page, title: string) {
  const form = page.getByRole("form", { name: "New event" });
  await form.getByLabel("Event title").fill(title);
  await form.getByRole("checkbox", { name: /^No time/ }).check();
  await form.getByRole("button", { name: "Add goal" }).click();
  await expect(form.getByLabel("Event title")).toHaveValue("");
}

/** Puts an item under another from the list, by keyboard. */
async function put(page: Page, title: string, parent: string) {
  await list(page).getByRole("button", { name: `Arrange ${title}`, exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: `Arrange ${title}` });
  await dialog.getByRole("combobox").selectOption({ label: parent });
  await dialog.getByRole("button", { name: "Put under" }).press("Enter");
  await expect(dialog.getByRole("status")).toHaveText(`Now under ${parent}.`);
  await page.keyboard.press("Escape");
  await expect(list(page).getByRole("button", { name: new RegExp(`^${title}`) })).toBeFocused();
}

test("items under others: put, order, fold and delete, by keyboard", async ({ page, browser }) => {
  const user = username("nest");
  await register(page, user, "Nests");
  await expectSignedIn(page, user);
  for (const title of ["Wake up", "Brush teeth", "Breakfast", "Toast"]) await add(page, title);
  await put(page, "Brush teeth", "Wake up");
  await put(page, "Breakfast", "Wake up");
  await put(page, "Toast", "Breakfast");
  await expect(under(page, "Wake up")).toHaveText(["Brush teeth", "Breakfast"]);
  await expect(under(page, "Breakfast")).toHaveText(["Toast"]);
  await expectAccessible(page, "items under others");

  await list(page).getByRole("button", { name: "Arrange Breakfast" }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Arrange Breakfast" });
  await expectAccessible(page, "arranging an item");
  await dialog.getByRole("button", { name: "Move up" }).press("Enter");
  await expect(dialog.getByRole("status")).toHaveText("Now 1 of 2.");
  await expect(dialog.getByRole("button", { name: "Move up" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(under(page, "Wake up")).toHaveText(["Breakfast", "Brush teeth"]);

  const other = await (await browser.newContext()).newPage();
  await signIn(other, user);
  await list(other).getByRole("button", { name: "3 under Wake up" }).click();
  await expect(under(other, "Wake up")).toHaveText(["Breakfast", "Brush teeth"]);
  await other.context().close();

  // A new one right under another, from where that is arranged.
  await list(page).getByRole("button", { name: "Arrange Brush teeth" }).press("Enter");
  const place = page.getByRole("dialog", { name: "Arrange Brush teeth" });
  await place.getByLabel("New goal under this").fill("Floss");
  await page.keyboard.press("Enter");
  await expect(place.getByRole("status")).toHaveText("“Floss” added.");
  await expect(place.getByLabel("New goal under this")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(under(page, "Brush teeth")).toHaveText(["Floss"]);
  await list(page).getByRole("button", { name: /^Floss/ }).press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).press("Enter");
  await expect(under(page, "Brush teeth")).toHaveCount(0);

  await list(page).getByRole("button", { name: "3 under Wake up" }).press("Enter");
  await expect(list(page).getByRole("listitem")).toHaveCount(1);
  await page.reload();
  await expect(list(page).getByRole("listitem")).toHaveCount(1);
  await list(page).getByRole("button", { name: "3 under Wake up" }).press("Enter");
  await list(page).getByRole("button", { name: "1 under Breakfast" }).press("Enter");
  await expect(list(page).getByRole("listitem")).toHaveCount(4);

  await list(page).getByRole("button", { name: "Wake up", exact: true }).press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).press("Enter");
  await expect(page.getByText("“Wake up” was removed. The 2 items under it are now on their own.")).toBeVisible();
  await expect(under(page, "Breakfast")).toHaveText(["Toast"]);
});

test("checking off an item makes the first one under it next, and so on, by keyboard", async ({ page }) => {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  await page.clock.install({ time: noon });
  const user = username("nestnext");
  await register(page, user, "Next");
  await expectSignedIn(page, user);
  const form = page.getByRole("form", { name: "New event" });
  const pad = (n: number) => String(n).padStart(2, "0");
  const today = `${noon.getFullYear()}-${pad(noon.getMonth() + 1)}-${pad(noon.getDate())}`;
  for (const [title, hour] of [["Wake up", "07"], ["Brush teeth", "08"], ["Breakfast", "09"], ["Work", "06"]]) {
    await form.getByLabel("Event title").fill(title!);
    await form.getByLabel("Start time").fill(`${today}T${hour}:00`);
    await form.getByRole("button", { name: /repeat/i }).click();
    await form.getByRole("button", { name: "Add event" }).click();
    await expect(form.getByLabel("Event title")).toHaveValue("");
  }
  const put = async (title: string) => {
    await list(page).getByRole("button", { name: `Arrange ${title}`, exact: true }).press("Enter");
    const dialog = page.getByRole("dialog", { name: `Arrange ${title}` });
    await dialog.getByRole("combobox").selectOption({ label: "Wake up" });
    await dialog.getByRole("button", { name: "Put under" }).press("Enter");
    await expect(dialog.getByRole("status")).toHaveText("Now under Wake up.");
    await page.keyboard.press("Escape");
  };
  await put("Brush teeth");
  await put("Breakfast");
  await page.reload();
  const titles = () => list(page).locator(".task-list-title").allTextContents();
  await expect.poll(titles).toEqual(["Work", "Wake up"]);

  await list(page).getByRole("checkbox", { name: "Done: Wake up" }).press("Space");
  await expect.poll(titles).toEqual(["Next: Brush teeth", "Work", "Breakfast"]);
  await expect(list(page).getByRole("status").first()).toContainText("“Wake up” is done. Next: Brush teeth.");
  for (const [width, text, colors] of [
    [1280, 100, "none"],
    [390, 100, "none"],
    [390, 200, "none"],
    [390, 200, "active"],
  ] as const) {
    await page.setViewportSize({ width, height: process.env.PICTURES ? 3000 : 844 });
    await page.emulateMedia({ forcedColors: colors });
    await page.evaluate((percent) => (document.documentElement.style.fontSize = `${percent}%`), text);
    await expectFits(page, `${width}px, ${text}% text`);
    const at = `${width}px, ${text}% text, forced colours ${colors}`;
    const cut = await page.evaluate(() => Array.from(document.querySelectorAll(".task-list-rows button")).some((b) => b.scrollWidth > b.clientWidth + 1));
    expect(cut, at).toBe(false);
    await expectAccessible(page, at);
    if (process.env.PICTURES) {
      await page.addStyleTag({ content: ":root{font-family:'Liberation Sans'!important}" });
      await list(page).screenshot({ path: `${process.env.PICTURES}/next-${width}-${text}-${colors}.png` });
    }
  }
  await list(page).getByRole("checkbox", { name: "Done: Brush teeth" }).press("Space");
  await expect.poll(titles).toEqual(["Next: Breakfast", "Work"]);
  await expect(list(page).getByRole("checkbox", { name: "Done: Breakfast" })).toBeFocused();

  // Tomorrow starts over.
  await page.clock.setFixedTime(new Date(noon.getTime() + 86_400_000));
  await expect.poll(async () => (await titles()).filter((title) => title.startsWith("Next"))).toEqual([]);
  await expect(list(page).getByRole("button", { name: "2 under Wake up" })).toBeVisible();
});

test("five levels fit a phone, large text and forced colours", async ({ page }) => {
  const user = username("nestsize");
  await register(page, user, "Sizes");
  await expectSignedIn(page, user);
  const titles = ["Morning", "Wake up", "Breakfast", "Toast", "Butter and marmalade"];
  for (const title of titles) await add(page, title);
  for (let i = 1; i < titles.length; i++) await put(page, titles[i]!, titles[i - 1]!);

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
    const check = async (what: string, box: string, target: string) => {
      const m = await page.evaluate(
        ([boxes, targets]) => ({
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          cut: Array.from(document.querySelectorAll(boxes!)).filter((e) => e.scrollWidth > e.clientWidth + 1).length,
          small: Array.from(document.querySelectorAll(targets!)).filter((e) => {
            const { width: w, height: h } = e.getBoundingClientRect();
            return w < 24 || h < 24;
          }).length,
          // The name of the deepest one needs room for more than a letter or two.
          narrow: Math.min(...Array.from(document.querySelectorAll(".task-list-title")).map((e) => e.getBoundingClientRect().width)) < 60,
        }),
        [box, target]
      );
      expect(m, `${what} at ${at}`).toEqual({ page: 0, cut: 0, small: 0, narrow: false });
      await expectAccessible(page, `${what} at ${at}`);
      if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/nest-${what}-${width}-${text}-${colors}.png` });
    };
    await list(page).getByRole("button", { name: /^Morning/ }).scrollIntoViewIfNeeded();
    await check("list", ".task-list-rows, .task-list-row, .task-list-row button", ".task-list-row button, .task-list-check");
    await list(page).getByRole("button", { name: "Arrange Wake up" }).click();
    await check("dialog", ".modal-dialog, .nesting-fields", ".nesting-fields button, .nesting-fields select, .nesting-fields input");
    await page.keyboard.press("Escape");
  }
});
