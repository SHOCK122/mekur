import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAccessible, expectFits, expectSignedIn, register, signIn, timelineItem, username, withHorizontalLayout } from "./helpers.js";

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const goal = (page: Page, title: string) =>
  list(page).getByRole("button", { name: new RegExp(`^(?!Arrange ).*${title}`) });
const form = (page: Page) => page.getByRole("form", { name: "New event" });
const announcer = (page: Page) => page.getByTestId("timeline-announcer");

/** A date `days` from today, as a date field has it and as people read it. */
const dayFrom = (page: Page, days: number) =>
  page.evaluate((n) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    const pad = (x: number) => String(x).padStart(2, "0");
    return {
      value: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      text: d.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
    };
  }, days);

/** Opens the part of a form with the deadline. */
async function unfold(part: Locator) {
  const button = part.getByRole("button", { name: /^Deadline/ });
  if ((await button.getAttribute("aria-expanded")) === "false") await button.press("Enter");
}

async function add(page: Page, title: string, date: string, time?: string) {
  await form(page).getByLabel("Event title").fill(title);
  await form(page).getByRole("checkbox", { name: /^No time/ }).check();
  await unfold(form(page));
  await form(page).getByLabel("Due date").fill(date);
  if (time) await form(page).getByLabel("Due time (optional)").fill(time);
  await form(page).getByRole("button", { name: "Add goal" }).press("Enter");
  await expect(form(page).getByLabel("Event title")).toHaveValue("");
}

const picture = async (page: Page, name: string) => {
  if (process.env.PICTURES) await page.screenshot({ path: `${process.env.PICTURES}/deadline-${name}.png`, fullPage: true });
};

test("a deadline: set, moved, undone and removed, by keyboard and by dragging", async ({ page }) => {
  await withHorizontalLayout(page);
  const user = username("deadline");
  await register(page, user, "Deadline");
  await expectSignedIn(page, user);
  // Two days, so that the end of today is always in view.
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(page.locator(".timeline-scale")).toHaveText("3 days");

  const today = await dayFrom(page, 0);
  await add(page, "Send Sam a card", today.value);
  const due = timelineItem(page, "Due: Send Sam a card");
  await expect(due).toBeVisible();
  await expect(goal(page, "Send Sam a card")).toContainText("by today");
  await expectAccessible(page, "a deadline");

  await due.press("ArrowRight");
  await expect(announcer(page)).toContainText(/^Send Sam a card is now due /);
  await expect(due).toBeFocused();
  await expect(goal(page, "Send Sam a card")).toContainText("by tomorrow");
  await page.keyboard.press("Control+z");
  await expect(goal(page, "Send Sam a card")).toContainText("by today");

  // A drag of a day. The keys may have moved the view.
  await page.getByRole("button", { name: "Now", exact: true }).click();
  await due.scrollIntoViewIfNeeded();
  const box = (await due.boundingBox())!;
  const width = (await page.locator(".timeline-viewport").boundingBox())!.width;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - width / 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const yesterday = await dayFrom(page, -1);
  await expect(goal(page, "Send Sam a card")).toContainText(/Overdue: .*/);
  await expect(goal(page, "Send Sam a card")).toContainText(yesterday.text);

  // Overdue, it is still there after a reload, and without a time.
  await page.reload();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await page.getByRole("button", { name: "Move back in time" }).click();
  await page.getByRole("button", { name: "Move back in time" }).click();
  await expect(due).toBeVisible();
  await due.click();
  const dialog = page.getByRole("dialog", { name: "Edit Send Sam a card" });
  await unfold(dialog);
  await expect(dialog.getByLabel("Due date")).toHaveValue(yesterday.value);
  await expect(dialog.getByLabel("Due time (optional)")).toHaveValue("");
  await expectAccessible(page, "the panel of a deadline");
  await dialog.getByLabel("Due time (optional)").fill("17:00");
  await dialog.getByRole("button", { name: "Save" }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(goal(page, "Send Sam a card")).toContainText("5:00");

  await goal(page, "Send Sam a card").press("Enter");
  await unfold(dialog);
  await dialog.getByLabel("Due date").fill("");
  await dialog.getByRole("button", { name: "Save" }).press("Enter");
  await expect(form(page).getByText("No longer on the timeline, still one of your goals")).toBeAttached();
  await expect(due).toHaveCount(0);
  await expect(goal(page, "Send Sam a card")).toBeFocused();
});

test("a deadline without a time is the same day in every time zone, one with a time isn't", async ({ browser }) => {
  const user = username("deadzones");
  const open = async (timezoneId: string) => {
    const context = await browser.newContext({ timezoneId });
    return context.newPage();
  };
  const auckland = await open("Pacific/Auckland");
  await register(auckland, user, "Zones");
  await expectSignedIn(auckland, user);
  await add(auckland, "Card", "2031-01-14");
  await add(auckland, "Call", "2031-01-14", "09:00");
  await expect(goal(auckland, "Card")).toContainText("Jan 14, 2031");
  await expect(goal(auckland, "Call")).toContainText("Jan 14, 2031");

  const newYork = await open("America/New_York");
  await signIn(newYork, user);
  await expect(goal(newYork, "Card")).toContainText("Jan 14, 2031");
  await expect(goal(newYork, "Call")).toContainText("Jan 13, 2031");
  await auckland.context().close();
  await newYork.context().close();
});

test("deadlines fit every layout, a phone, large text and forced colours", async ({ page }) => {
  const user = username("deadsize");
  await register(page, user, "Sizes");
  await expectSignedIn(page, user);
  await page.getByRole("button", { name: "Zoom out" }).click();
  const today = await dayFrom(page, 0);
  await add(page, "Send Sam a card", today.value);
  await add(page, "Paper", today.value);
  await add(page, "Pay rent", today.value, "23:30");
  await page.getByRole("button", { name: "Layout options" }).click();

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
    for (const layout of ["horizontal:forward", "horizontal:reverse", "vertical:forward", "vertical:reverse"]) {
      await page.locator(".timeline-controls-panel select").first().selectOption(layout);
      const at = `${width}px, ${text}% text, forced colours ${colors}, ${layout}`;
      await page.waitForTimeout(100);
      const m = await page.evaluate(() => {
        const rect = (e: Element) => e.getBoundingClientRect();
        const view = rect(document.querySelector(".timeline-viewport")!);
        const names = Array.from(document.querySelectorAll(".event-modal-label")).map((e) => ({
          name: rect(e),
          line: rect(document.querySelector(`[data-testid="event-modal-${(e as HTMLElement).dataset.eventId}"] .event-modal-fill`)!),
          mark: rect(e.querySelector(".due-mark")!),
        }));
        return {
          names,
          view: { left: view.left, right: view.right },
          overlap: names.some((a, i) =>
            names.slice(i + 1).some(
              ({ name: b }) =>
                a.name.left < b.right - 0.5 && b.left < a.name.right - 0.5 && a.name.top < b.bottom - 0.5 && b.top < a.name.bottom - 0.5
            )
          ),
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(m.names.length, at).toBe(3);
      expect(m.overlap, `names overlap at ${at}`).toBe(false);
      expect(m.page, `the page scrolls sideways at ${at}`).toBeLessThanOrEqual(0);
      for (const { name, line, mark } of m.names) {
        expect(mark.width, at).toBeGreaterThan(8);
        // All of it, beside the line on the side of the day it is in, or
        // from where the view begins when it doesn't fit there.
        if (!layout.startsWith("horizontal")) continue;
        expect(name.left, at).toBeGreaterThanOrEqual(m.view.left);
        expect(name.right, at).toBeLessThanOrEqual(m.view.right);
        const [past, room] =
          layout === "horizontal:forward"
            ? [name.right - line.right, line.right - m.view.left]
            : [line.left - name.left, m.view.right - line.left];
        expect(past, at).toBeLessThanOrEqual(Math.max(0, name.width - room) + 3);
      }
      await expectAccessible(page, at);
      await picture(page, `${width}-${text}-${colors}-${layout.replace(":", "-")}`);
    }
    await form(page).getByLabel("Due date").fill(today.value);
    const cut = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".deadline-fields input, .task-list button")).some((e) => e.scrollWidth > e.clientWidth + 1)
    );
    expect(cut, `cut off at ${width}px, ${text}%`).toBe(false);
    await picture(page, `form-${width}-${text}-${colors}`);
    await form(page).getByLabel("Due date").fill("");
  }
});
