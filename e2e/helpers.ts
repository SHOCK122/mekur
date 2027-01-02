import { execFile } from "node:child_process";
import { promisify } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { E2E_DATABASE_URL } from "./env.js";

/** Usernames unique to this run, so a reused database never collides. */
const RUN = Date.now().toString(36);
export function username(name: string): string {
  return `${name}_${RUN}`;
}
export const PASSWORD = "correct-horse-battery";

/** Fails on any WCAG 2.2 A/AA violation axe can detect in what's on screen. */
export async function expectAccessible(page: Page, what: string) {
  // Mid-animation colours (a panel fading in) aren't what people read, and
  // would make contrast results depend on timing. Wait for them to settle.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running")
  );
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.help} -- ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`
  );
  expect(summary, `axe violations on ${what}`).toEqual([]);
}

/** For tests of the timeline with time across: as if that had been chosen on
 * this device before. Call it before the page is opened. */
export async function withHorizontalLayout(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      "schedule-app:timeline-layout",
      JSON.stringify({ axis: "horizontal", direction: "forward", base: "bottom" })
    );
  });
}

export async function register(page: Page, user: string, displayName: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Need an account? Register" }).click();
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Display name").fill(displayName);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
}

export async function signIn(page: Page, user: string) {
  await page.goto("/");
  await page.getByLabel("Username").fill(user);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expectSignedIn(page, user);
}

export async function expectSignedIn(page: Page, user: string) {
  // Real scrypt runs first, so this can take a couple of seconds.
  await expect(page.getByText(`Signed in as ${user}`)).toBeVisible({ timeout: 30_000 });
}

/** The event's label on the timeline. */
export function timelineItem(page: Page, title: string) {
  return page.getByRole("region", { name: "Timeline" }).getByRole("button", { name: title, exact: true });
}

/** A datetime-local value `minutes` from now, in the browser's local time. */
export function localInput(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:00`
  );
}

/** Presses Tab until the element matching `accessibleName` has focus. */
export async function tabTo(page: Page, accessibleName: string, maxPresses = 60) {
  for (let i = 0; i < maxPresses; i++) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el?.getAttribute("aria-label") ?? el?.textContent?.trim() ?? "";
    });
    if (focused === accessibleName) return;
  }
  throw new Error(`Tab never reached "${accessibleName}" in ${maxPresses} presses`);
}

/** Creates invite codes with the real CLI, against the e2e database. */
export async function createInviteCode(): Promise<string> {
  const { stdout } = await promisify(execFile)(
    "npx",
    ["tsx", "apps/api/src/cli/invites.ts", "create", "--count", "1"],
    { env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL } }
  );
  // Lines look like "  <label>  <code>".
  const line = stdout.split("\n").find((l) => /^\s{2}\S+\s{2}\S+\s*$/.test(l));
  if (!line) throw new Error(`No code in invites CLI output:\n${stdout}`);
  return line.trim().split(/\s+/)[1]!;
}

/** Waits until the page is no wider than the window. Right after the window
 * changed it can be, for a moment. */
export async function expectFits(page: Page, at: string) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), at)
    .toBe(0);
}
