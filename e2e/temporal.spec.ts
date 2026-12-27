import { expect, test } from "@playwright/test";
import { expectSignedIn, register, username } from "./helpers.js";

const isPolyfill = (url: string) => /temporal-polyfill/.test(url);

for (const builtIn of [true, false]) {
  test(`the app opens ${builtIn ? "with" : "without"} built-in Temporal`, async ({ page }) => {
    if (!builtIn) await page.addInitScript(() => void delete (globalThis as { Temporal?: unknown }).Temporal);
    const fetched: string[] = [];
    page.on("request", (request) => fetched.push(request.url()));
    const user = username(builtIn ? "tess" : "theo");
    await register(page, user, "Tess Test");
    await expectSignedIn(page, user);
    expect(await page.evaluate(() => "Temporal" in globalThis)).toBe(true);
    expect(fetched.some(isPolyfill)).toBe(!builtIn);
  });
}
