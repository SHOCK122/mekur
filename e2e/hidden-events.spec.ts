import { expect, test } from "@playwright/test";
import { expectAccessible, expectSignedIn, localInput, register, timelineItem, username, withHorizontalLayout } from "./helpers.js";

test("an event can't be lost by moving a series past its end or skipping its last occurrence", async ({ page }) => {
  await withHorizontalLayout(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const user = username("hal");
  await register(page, user, "Hal Test");
  await expectSignedIn(page, user);
  await page.getByLabel("Event title").fill("Water plants");
  await page.getByRole("button", { name: /Repeat/ }).click();
  await page.getByLabel("Repeat until").fill(localInput(0).slice(0, 10));
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(timelineItem(page, "Water plants")).toBeVisible();

  // Moved past its end with the keyboard: zoomed out this far, a press is an hour or more.
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Zoom out" }).click();
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/events/"));
  await timelineItem(page, "Water plants").focus();
  for (let i = 0; i < 24; i++) await page.keyboard.press("ArrowRight");
  await saved;
  await expect(page.getByText(/moved past the end of its repeat, which is now/)).toHaveCount(1);
  await page.reload();
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(timelineItem(page, "Water plants")).toBeVisible();

  // Its only occurrence can't be skipped.
  await timelineItem(page, "Water plants").click();
  await page.getByRole("dialog", { name: "Edit Water plants" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("dialog", { name: "Delete recurring event" })).toContainText("no other occurrences left");
  await expect(page.getByRole("button", { name: "Skip this one" })).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel" }).click();
});

test("a stored series without occurrences can be opened and corrected", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const user = username("hope");
  await register(page, user, "Hope Test");
  await expectSignedIn(page, user);
  // Saved without the form's checks, as an older version did.
  await page.evaluate(async () => {
    const [events, session] = await Promise.all(["/src/lib/events.ts", "/src/lib/session.ts"].map((m) => import(m)));
    const start = Date.now();
    await events.createEvent(session.loadSession(), {
      title: "Water plants",
      startTime: new Date(start).toISOString(),
      recurrence: { freq: "DAILY", interval: 1, until: new Date(start - 86_400_000).toISOString() },
    });
  });
  await page.reload();

  const list = page.getByRole("region", { name: "1 event isn’t on the timeline" });
  await expect(list).toBeVisible();
  await expect(timelineItem(page, "Water plants")).toHaveCount(0);
  await expectAccessible(page, "the list of events that aren't on the timeline");
  await list.getByRole("button", { name: "Open Water plants" }).press("Enter");
  const panel = page.getByRole("dialog", { name: "Edit Water plants" });
  await panel.getByLabel("Repeat until").fill(localInput(2 * 24 * 60).slice(0, 10));
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(timelineItem(page, "Water plants")).toBeVisible();
  await expect(list).toHaveCount(0);
});
