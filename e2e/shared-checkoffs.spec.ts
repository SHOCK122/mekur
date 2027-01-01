import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectSignedIn, register, signIn, username } from "./helpers.js";

const list = (page: Page) => page.getByRole("region", { name: /^Today/ });
const box = (page: Page, title: string) => list(page).getByRole("checkbox", { name: `Done: ${title}` });
const row = (page: Page, title: string) => list(page).getByRole("button", { name: new RegExp(`^(?!Arrange ).*${title}`) });

async function add(page: Page, title: string) {
  const form = page.getByRole("form", { name: "New event" });
  await form.getByLabel("Event title").fill(title);
  await form.getByRole("checkbox", { name: /^No time/ }).check();
  await form.getByRole("button", { name: "Add goal" }).click();
  await expect(form.getByLabel("Event title")).toHaveValue("");
}
async function openShare(page: Page, title: string) {
  await row(page, title).first().press("Enter");
  await page.getByRole("dialog", { name: `Edit ${title}` }).getByRole("button", { name: "Share" }).press("Enter");
  return page.getByRole("dialog", { name: `Share ${title}` });
}
/** What is stored on this device about files that are shared: for each, how
 * many items it has. */
const files = (page: Page) =>
  page.evaluate(() =>
    Object.entries({ ...localStorage })
      .filter(([key]) => key.includes(":group:"))
      .map(([, value]) => Object.keys(JSON.parse(value).contents.sections).length)
      .sort()
  );

test("what was checked off stays so when the item is shared by name and then with a code", async ({ page, browser }) => {
  const [ada, bob, kim] = [username("groupa"), username("groupb"), username("groupc")];
  const [other, third, phone] = await Promise.all([1, 2, 3].map(async () => (await browser.newContext()).newPage()));
  await Promise.all([register(page, ada, "Group A"), register(other!, bob, "Group B"), register(third!, kim, "Group C")]);
  await Promise.all([expectSignedIn(page, ada), expectSignedIn(other!, bob), expectSignedIn(third!, kim)]);
  const failed: string[] = [];
  page.on("response", (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.url()}`));

  await add(page, "Book flights");
  await add(page, "Find hotel");
  await box(page, "Book flights").press("Space");
  await expect(list(page).getByRole("status")).toHaveText("“Book flights” is done.");

  for (const title of ["Find hotel", "Book flights"]) {
    if (title === "Book flights") await list(page).getByRole("button", { name: /^Done \(1\)/ }).press("Enter");
    const share = await openShare(page, title);
    await expect(share).toContainText("can also see what was checked off in it, now and before they joined");
    await expectAccessible(page, "the share dialog");
    await share.getByLabel("Username or one-time code").fill(bob);
    await share.getByRole("button", { name: "Send invitation" }).press("Enter");
    await expect(share.getByText("Invitation sent to Group B.")).toBeVisible();
    await share.getByRole("button", { name: "Done" }).press("Enter");
  }
  await expect.poll(() => files(page)).toEqual([2]);

  // On another device, which has to read it from the shared file.
  await signIn(phone!, ada);
  await expectSignedIn(phone!, ada);
  await expect(list(phone!).getByRole("button", { name: /^Done \(1\)/ })).toBeVisible();
  await expect(box(phone!, "Find hotel")).not.toBeChecked();

  await other!.reload();
  const invitations = other!.getByRole("region", { name: "Invitations" });
  for (let left = 2; left > 0; left--) {
    await invitations.getByRole("button", { name: "Accept" }).first().press("Enter");
    await expect(invitations.getByRole("button", { name: "Accept" })).toHaveCount(left - 1);
  }
  await expect(row(other!, "Find hotel").first()).toBeVisible();

  // With a code it gets a file of its own.
  const share = await openShare(page, "Book flights");
  await share.getByRole("button", { name: "Create a shareable event code" }).press("Enter");
  const code = await share.locator(".share-code-value").textContent();
  await share.getByRole("button", { name: "Done" }).press("Enter");
  await expect.poll(() => files(page)).toEqual([1, 2]);

  await third!.getByRole("button", { name: /code/i }).first().click();
  await third!.getByLabel(/event code/i).fill(code!);
  await third!.getByRole("button", { name: /^(Add|Join|Redeem)/ }).first().click();
  await expect(row(third!, "Book flights").first()).toBeVisible();
  await expect.poll(() => files(third!)).toEqual([1]);

  // The phone still knows the old file, and finds its way.
  await list(phone!).getByRole("button", { name: /^Done \(1\)/ }).press("Enter");
  await box(phone!, "Book flights").press("Space");
  await expect(list(phone!).getByRole("button", { name: /^Done \(/ })).toHaveCount(0);
  await expect
    .poll(async () => {
      await page.reload();
      await expect(row(page, "Book flights").first()).toBeVisible();
      return box(page, "Book flights").isChecked();
    })
    .toBe(false);
  expect(failed).toEqual([]);
});
