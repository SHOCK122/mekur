import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectFits, expectSignedIn, register, username } from "./helpers.js";

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const row = (page: Page, title: string) => list(page).getByRole("button", { name: new RegExp(`^${title}`) });

async function add(page: Page, title: string, parent?: string) {
  const form = page.getByRole("form", { name: "New event" });
  await form.getByLabel("Event title").fill(title);
  await form.getByRole("checkbox", { name: /^No time/ }).check();
  await form.getByRole("button", { name: "Add goal" }).click();
  await expect(form.getByLabel("Event title")).toHaveValue("");
  if (!parent) return;
  await list(page).getByRole("button", { name: `Arrange ${title}`, exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: `Arrange ${title}` });
  await dialog.getByRole("combobox").selectOption({ label: parent });
  await dialog.getByRole("button", { name: "Put under" }).press("Enter");
  await expect(dialog.getByRole("status")).toHaveText(`Now under ${parent}.`);
  await page.keyboard.press("Escape");
  await expect(row(page, title)).toBeFocused();
}

test("sharing an item with its tag and what is under it, by keyboard", async ({ page, browser }) => {
  const [ada, bob] = [username("giver"), username("getter")];
  const other = await (await browser.newContext()).newPage();
  await Promise.all([register(page, ada, "Giver"), register(other, bob, "Getter")]);
  await Promise.all([expectSignedIn(page, ada), expectSignedIn(other, bob)]);

  await add(page, "Holiday");
  await add(page, "Camping trip", "Holiday");
  await add(page, "Pack", "Camping trip");
  await add(page, "Tent", "Pack");
  await row(page, "Camping trip").press("Enter");
  const edit = page.getByRole("dialog", { name: "Edit Camping trip" });
  await edit.getByRole("button", { name: /^Tags/ }).press("Enter");
  await edit.getByRole("checkbox", { name: "life" }).press("Space");
  await edit.getByLabel("New tag").fill("outdoors");
  await edit.getByRole("button", { name: "Save" }).press("Enter");
  await expect(edit).toBeHidden();

  await row(page, "Camping trip").press("Enter");
  await edit.getByRole("button", { name: "Share" }).press("Enter");
  const share = page.getByRole("dialog", { name: "Share Camping trip" });
  const tags = share.getByRole("region", { name: "Tags" });
  await expect(tags).toContainText("Only you see: life, outdoors.");
  await tags.getByRole("button", { name: "Share these tags" }).press("Enter");
  await expect(tags.getByRole("status")).toHaveText("The tags are shared.");
  await expect(tags).toBeFocused();
  await expect(tags).toContainText("Shared: life, outdoors.");
  const along = share.getByRole("checkbox", { name: "Also send what is under it (2 items)" });
  await expect(along).not.toBeChecked();
  await along.press("Space");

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
    const found = await share.evaluate((dialog) => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cut: [dialog, ...Array.from(dialog.querySelectorAll("*"))].filter((e) => e.clientWidth > 0 && !e.matches("input") && !e.closest(".visually-hidden") && e.scrollWidth > e.clientWidth + 1).length,
      small: Array.from(dialog.querySelectorAll(".share-under label, .share-tags button")).filter((e) => {
        const box = e.getBoundingClientRect();
        return box.width < 24 || box.height < 24;
      }).length,
    }));
    expect(found, `the share dialog at ${at}`).toEqual({ page: 0, cut: 0, small: 0 });
    await expectAccessible(page, `the share dialog at ${at}`);
    if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/share-${width}-${text}-${colors}.png` });
  }

  await share.getByLabel("Username or one-time code").fill(bob);
  await share.getByRole("button", { name: "Send invitation" }).press("Enter");
  await expect(share.getByText("Invitation sent to Getter.")).toBeVisible();

  await other.reload();
  const invitations = other.getByRole("region", { name: "Invitations" });
  await expect(invitations.getByText(new RegExp(`^${ada} invited you to “Camping trip”.* and 2 items under it$`))).toBeVisible();
  await invitations.getByRole("button", { name: "Accept" }).press("Enter");
  const inside = (title: string) =>
    list(other).getByRole("list", { name: `Under ${title}` }).locator(":scope > li > .task-list-row .task-list-title");
  await list(other).getByRole("button", { name: "2 under Camping trip" }).press("Enter");
  await expect(inside("Camping trip")).toHaveText(["Pack"]);
  await list(other).getByRole("button", { name: "1 under Pack" }).press("Enter");
  await expect(inside("Pack")).toHaveText(["Tent"]);
  await expect(other.getByText("Holiday")).toHaveCount(0);
  await expectAccessible(other, "what came along");

  // "life" is one of their own, "outdoors" isn't.
  const show = other.getByRole("group", { name: "Show" });
  await expect(show.getByRole("checkbox")).toHaveCount(5);
  await show.getByRole("button", { name: "Only outdoors" }).press("Enter");
  await expect(row(other, "Camping trip")).toBeVisible();
  await expect(row(other, "Tent")).toHaveCount(0);
  await show.getByRole("checkbox", { name: "outdoors" }).press("Space");
  await expect(row(other, "Camping trip")).toHaveCount(0);

  await tags.getByRole("button", { name: "Make them private" }).press("Enter");
  await expect(tags.getByRole("status")).toHaveText("The tags are private again.");
  await other.reload();
  await expect(other.getByRole("group", { name: "Show" }).getByRole("checkbox", { name: "life" })).toBeVisible();
  await expect(other.getByRole("group", { name: "Show" }).getByRole("checkbox", { name: "outdoors" })).toHaveCount(0);
  await other.context().close();
});
