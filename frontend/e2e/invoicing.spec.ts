import { readFileSync } from "node:fs";

import { type APIRequestContext, expect, test } from "@playwright/test";

import { authFile, watchConsole } from "./helpers";

const BASE = "http://localhost:8000";

async function csrfHeaders(request: APIRequestContext): Promise<Record<string, string>> {
  await request.get("/api/v1/auth/csrf");
  const cookie = (await request.storageState()).cookies.find((c) => c.name === "mmh_csrftoken");
  return { "X-CSRFToken": cookie?.value ?? "", Referer: BASE };
}

async function post<T>(request: APIRequestContext, url: string, data: Record<string, unknown>): Promise<T> {
  const res = await request.post(url, { headers: await csrfHeaders(request), data });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()) as T;
}

test("a part is held for a job, then the final invoice takes it out and makes the QuickBooks file", async ({ browser }) => {
  // --- The parts counter sets up a fresh part with 5 on the shelf.
  const partsCtx = await browser.newContext({ storageState: authFile("parts"), acceptDownloads: true });
  const office = await partsCtx.newPage();
  const problems = watchConsole(office);
  const number = `E2E-WO-${Date.now().toString().slice(-6)}`;
  const part = await post<{ id: string }>(office.request, "/api/v1/parts", {
    manufacturer: "Hyundai",
    part_number: number,
    description: "Tilt cylinder seal kit",
    list_price: "40",
    cost: "22",
  });
  await post(office.request, "/api/v1/stock-movements/count", { part: part.id, counted: "5" });

  // --- A mechanic opens a job, puts 2 on it, logs time and completes it.
  const serviceCtx = await browser.newContext({ storageState: authFile("service") });
  const mech = await serviceCtx.newPage();
  await mech.goto("/service/new");
  await mech.getByLabel("Unit", { exact: true }).fill("HHKHFV30");
  await mech.getByRole("option", { name: /70D-9/ }).click();
  await mech.getByLabel("What's wrong (complaint)").fill(`Tilt cylinder leaking ${Date.now()}`);
  await mech.getByRole("button", { name: "Open work order" }).click();
  await expect(mech).toHaveURL(/\/service\/[0-9a-f-]{36}$/);
  const woUrl = new URL(mech.url()).pathname;
  const woNumber = (await mech.getByRole("heading", { level: 1 }).textContent()) ?? "";

  const parts = mech.locator("#parts-used");
  await parts.getByRole("button", { name: "Add part" }).click();
  const dialog = mech.getByRole("dialog");
  await expect(dialog.getByText(/held for the job/)).toBeVisible();
  await dialog.getByLabel("Part").fill(number);
  await expect(dialog.getByRole("option", { name: new RegExp(number) })).toContainText("5 on hand");
  await dialog.getByRole("option", { name: new RegExp(number) }).click();
  await dialog.getByLabel("How many").fill("2");
  await dialog.getByRole("button", { name: "Add part" }).click();
  await expect(mech.getByText(`${number} held for ${woNumber}.`)).toBeVisible();
  await expect(parts.getByText("Held for this job")).toBeVisible();

  await mech.getByLabel("Hours", { exact: true }).fill("1.5");
  await mech.getByRole("button", { name: "Add time" }).click();
  await mech.getByLabel("Correction").fill("Resealed tilt cylinder.");
  await mech.getByRole("button", { name: "Complete" }).click();
  await expect(mech.getByText("Completed", { exact: true }).first()).toBeVisible();
  // Mechanics can see the final invoice but not make it.
  const card = mech.locator("#final-invoice");
  await expect(card.getByText("Ready to invoice.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Make final invoice" })).toHaveCount(0);

  // Still on the shelf: 5 on hand, 2 held, 3 available.
  await office.goto(`/parts/${part.id}`);
  await expect(office.locator("#stock")).toContainText("held for work orders");
  await expect(office.locator("#stock")).toContainText("3 available");

  // --- The office makes the final invoice and downloads the file.
  await office.goto(woUrl);
  const invoice = office.locator("#final-invoice");
  await expect(invoice.getByRole("list", { name: "Invoice lines" })).toContainText(number);
  await invoice.getByRole("button", { name: "Make final invoice" }).click();
  await office.getByRole("alertdialog").getByRole("button", { name: "Make final invoice" }).click();
  await expect(office.getByText("Invoice made. Download it for QuickBooks.")).toBeVisible();
  await expect(invoice.getByText(/Invoiced to Katahdin Lumber/)).toBeVisible();

  const [download] = await Promise.all([
    office.waitForEvent("download"),
    invoice.getByRole("link", { name: "Download for QuickBooks" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${woNumber}.iif`);
  const text = readFileSync(await download.path(), "latin1");
  expect(text.startsWith("!TRNS\t")).toBeTruthy();
  expect(text).toContain(`\t${woNumber}\t`);
  expect(text).toContain(`${number} Tilt cylinder seal kit`);

  // The parts came out of stock; the work order is locked.
  await office.goto(`/parts/${part.id}`);
  await expect(office.locator("#stock")).not.toContainText("held for work orders");
  await expect(office.locator("#stock")).toContainText("3");
  await mech.reload();
  await expect(mech.locator("#parts-used").getByRole("button", { name: "Add part" })).toHaveCount(0);
  await expect(mech.getByRole("button", { name: "Reopen" })).toHaveCount(0);
  expect(problems).toEqual([]);
  await partsCtx.close();
  await serviceCtx.close();
});

test.describe("as admin", () => {
  test.use({ storageState: authFile("admin") });

  test("QuickBooks settings are saved", async ({ page }) => {
    await page.goto("/admin/quickbooks");
    await expect(page.getByRole("heading", { name: "QuickBooks", level: 1 })).toBeVisible();
    await page.getByLabel("Terms").fill("Net 15");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("QuickBooks settings saved")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Terms")).toHaveValue("Net 15");
    await page.getByLabel("Terms").fill("Net 30");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("QuickBooks settings saved")).toBeVisible();
  });
});
