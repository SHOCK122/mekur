import { expect, test, type Browser, type Page } from "@playwright/test";
import { expectSignedIn, localInput, register, timelineItem, username, withHorizontalLayout } from "./helpers.js";

/** An account with one event, open on two devices. The second one has read
 * the event, and doesn't read it again until it saves something. */
async function twoDevices(page: Page, browser: Browser, name: string): Promise<Page> {
  const user = username(name);
  await register(page, user, `${name} Test`);
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill("Dentist");
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Dentist")).toBeVisible();

  const second = await browser.newContext({ storageState: await page.context().storageState() });
  const other = await second.newPage();
  await other.goto("/");
  await expect(timelineItem(other, "Dentist")).toBeVisible();
  await expect(other.getByText("Loading…")).toHaveCount(0);
  return other;
}

async function rename(page: Page, title: string) {
  await timelineItem(page, "Dentist").click();
  const panel = page.getByRole("dialog", { name: "Edit Dentist" });
  await panel.getByLabel("Title", { exact: true }).fill(title);
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(timelineItem(page, title)).toBeVisible();
}

test("a change made on one device survives moving the event on another", async ({ page, browser }) => {
  await withHorizontalLayout(page);
  const other = await twoDevices(page, browser, "mia");
  await rename(page, "Dentist, Elm Street");

  // Only the time changes here; the title isn't touched.
  const saved = other.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/events/"));
  await timelineItem(other, "Dentist").focus();
  await other.keyboard.press("ArrowRight");
  await saved;
  await expect(timelineItem(other, "Dentist, Elm Street")).toBeVisible();
});

test("a change made on one device survives saving the form on another", async ({ page, browser }) => {
  const other = await twoDevices(page, browser, "max");
  await timelineItem(other, "Dentist").click();
  const panel = other.getByRole("dialog", { name: "Edit Dentist" });
  await panel.getByLabel("Mark as important").check();
  // Saved while the form is open here.
  await rename(page, "Dentist, Elm Street");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(timelineItem(other, "Important: Dentist, Elm Street")).toBeVisible();
  await page.reload();
  await timelineItem(page, "Important: Dentist, Elm Street").click();
  await expect(page.getByRole("dialog").getByLabel("Mark as important")).toBeChecked();
});

test("an end changed on one device moves along with an event moved on another", async ({ page, browser }) => {
  const other = await twoDevices(page, browser, "may");
  const open = async (on: Page) => {
    await timelineItem(on, "Dentist").click();
    return on.getByRole("dialog", { name: "Edit Dentist" });
  };
  // The second device has the form open while the first moves the event.
  const theirs = await open(other);
  await theirs.getByLabel("Ends").fill(localInput(60));
  const mine = await open(page);
  await mine.getByLabel("Starts").fill(localInput(-6 * 60));
  await mine.getByRole("button", { name: "Save" }).click();
  await expect(mine).toHaveCount(0);

  await theirs.getByRole("button", { name: "Save" }).click();
  await expect(theirs).toHaveCount(0);
  const result = await open(other);
  await expect(result.getByLabel("Starts")).toHaveValue(/T/);
  const [start, end] = await Promise.all(["Starts", "Ends"].map((name) => result.getByLabel(name).inputValue()));
  const hours = (Date.parse(end!) - Date.parse(start!)) / 3_600_000;
  // About an hour, not seven.
  expect(hours).toBeGreaterThan(0.9);
  expect(hours).toBeLessThan(1.1);
});

test("saving an event deleted on another device says so", async ({ page, browser }) => {
  const other = await twoDevices(page, browser, "mo");
  await timelineItem(page, "Dentist").click();
  await page.getByRole("dialog", { name: "Edit Dentist" }).getByRole("button", { name: "Delete" }).click();
  await expect(timelineItem(page, "Dentist")).toHaveCount(0);

  await timelineItem(other, "Dentist").click();
  const panel = other.getByRole("dialog", { name: "Edit Dentist" });
  await panel.getByLabel("Mark as important").check();
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(other.getByRole("alert")).toContainText("has been deleted");
  await expect(timelineItem(other, "Dentist")).toHaveCount(0);
});

test("the same field changed on both devices: the second person is told, and can replace it", async ({ page, browser }) => {
  const other = await twoDevices(page, browser, "moe");
  await timelineItem(other, "Dentist").click();
  const panel = other.getByRole("dialog", { name: /^Edit / });
  await panel.getByLabel("Title", { exact: true }).fill("Dentist at noon");
  await rename(page, "Dentist, Elm Street");

  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByRole("alert")).toContainText("changed the title");
  // Nothing was overwritten, and what was typed is still there.
  await expect(timelineItem(other, "Dentist, Elm Street")).toBeAttached();
  await expect(panel.getByLabel("Title", { exact: true })).toHaveValue("Dentist at noon");

  await panel.getByRole("button", { name: "Save" }).click();
  await expect(timelineItem(other, "Dentist at noon")).toBeVisible();
  await page.reload();
  await expect(timelineItem(page, "Dentist at noon")).toBeVisible();
});
