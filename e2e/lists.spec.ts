import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectFits, expectSignedIn, register, signIn, username } from "./helpers.js";

const lists = (page: Page) => page.getByRole("region", { name: "Lists" });
const texts = (page: Page) => page.getByRole("dialog").locator(".list-entry-text");

test("a list: make, fill, tick, order, clear and share it, by keyboard", async ({ page, browser }) => {
  const [ada, bob] = [username("lister"), username("reader")];
  const other = await (await browser.newContext()).newPage();
  await Promise.all([register(page, ada, "Lister"), register(other, bob, "Reader")]);
  await Promise.all([expectSignedIn(page, ada), expectSignedIn(other, bob)]);

  await lists(page).getByLabel("Name of the new list").fill("Groceries");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Groceries" });
  const field = dialog.getByRole("textbox", { name: "New entry" });
  await expect(field).toBeFocused();
  for (const text of ["milk", "a very long entry that has to go on to a second line on a phone", "bread", "eggs"]) {
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  }
  await expect(texts(page)).toHaveCount(4);
  await expect(field).toBeFocused();

  await dialog.getByRole("button", { name: "Edit eggs" }).press("Enter");
  await expect(dialog.getByRole("textbox", { name: "Text" })).toBeFocused();
  await dialog.getByRole("button", { name: "Move up" }).press("Enter");
  await expect(dialog.getByRole("status")).toHaveText("Now 3 of 4.");
  await expect(dialog.getByRole("button", { name: "Move up" })).toBeFocused();
  await expectAccessible(page, "changing an entry");
  await dialog.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(texts(page)).toHaveText(["milk", /^a very long/, "eggs", "bread"]);
  await dialog.getByRole("checkbox", { name: "milk" }).press("Space");
  await dialog.getByRole("checkbox", { name: "bread" }).press("Space");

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
    const check = async (what: string, box: string) => {
      const found = await page.evaluate((selector) => {
        const root = document.querySelector(selector)!;
        const all = [root, ...Array.from(root.querySelectorAll("*"))];
        return {
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          // Each on a line of its own, with room for its text.
          narrow: Array.from(root.querySelectorAll(".list-panel li")).filter((li) => {
            const text = li.querySelector(".list-entry-text")!.getBoundingClientRect();
            return li.clientWidth < li.parentElement!.clientWidth || (text.height > 60 && text.width < 100);
          }).length,
          cut: all.filter((e) => e.clientWidth > 0 && !e.matches("input") && e.scrollWidth > e.clientWidth + 1).length,
          small: all.filter((e) => {
            const { width: w, height: h } = e.getBoundingClientRect();
            return e.matches("button, label") && (w < 24 || h < 24);
          }).length,
        };
      }, box);
      expect(found, `${what} at ${at}`).toEqual({ page: 0, narrow: 0, cut: 0, small: 0 });
      await expectAccessible(page, `${what} at ${at}`);
      if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/list-${what}-${width}-${text}-${colors}.png` });
    };
    await check("open", "dialog[open]");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    const button = lists(page).getByRole("button", { name: "Groceries 2 left" });
    await expect(button).toBeFocused();
    await check("page", ".lists");
    await button.press("Enter");
  }

  await dialog.getByRole("button", { name: "Clear ticked (2)" }).press("Enter");
  await expect(texts(page)).toHaveText([/^a very long/, "eggs"]);
  await dialog.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(texts(page)).toHaveCount(4);
  await expect(dialog.getByRole("checkbox", { name: "milk" })).toBeChecked();

  // It is all there on another device, ticks too.
  const device = await (await browser.newContext()).newPage();
  await signIn(device, ada);
  await lists(device).getByRole("button", { name: "Groceries 2 left" }).press("Enter");
  await expect(texts(device)).toHaveText(["milk", /^a very long/, "eggs", "bread"]);
  // Both change it, without having seen what the other did.
  await device.getByRole("textbox", { name: "New entry" }).fill("tea");
  await device.keyboard.press("Enter");
  await field.fill("rice");
  await field.press("Enter");
  await expect(texts(page)).toHaveCount(6);
  await device.reload();
  await lists(device).getByRole("button", { name: /^Groceries/ }).press("Enter");
  await expect(texts(device)).toHaveCount(6);
  await device.context().close();

  await dialog.getByRole("button", { name: "Share" }).press("Enter");
  const share = page.getByRole("dialog", { name: "Share Groceries" });
  await share.getByLabel("Username or one-time code").fill(bob);
  await share.getByRole("button", { name: "Send invitation" }).press("Enter");
  await expect(share.getByRole("status")).toHaveText("Invitation sent to Reader.");
  await page.keyboard.press("Escape");
  await expect(lists(page).getByRole("button", { name: /^Groceries/ })).toBeFocused();

  await other.reload();
  await other.getByRole("region", { name: "Invitations" }).getByRole("button", { name: "Accept" }).press("Enter");
  await lists(other).getByRole("button", { name: "Groceries 6 entries" }).press("Enter");
  await expect(texts(other)).toHaveCount(6);
  await expect(other.getByRole("dialog").getByRole("checkbox")).toHaveCount(0);
  await expectAccessible(other, "a list that can only be read");
  await other.context().close();
});
