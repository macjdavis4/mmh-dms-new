/**
 * Screenshots for parts held for work orders, the final invoice for
 * QuickBooks, work orders on supplier invoice lines, the Add customer form,
 * the unit drawing and the background worker on System health. Desktop,
 * tablet and phone, light and dark. Saved to docs/screenshots/post-launch/invoicing.
 *
 *   SCREENSHOT_PHASE=invoicing npx playwright test --project=screenshots
 */
import path from "node:path";

import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

import { authFile } from "../helpers";
import { newPage, shooter, THEMES, type Viewport, VIEWPORTS } from "./shots";

const OUT = process.env.SCREENSHOT_DIR ?? path.resolve(import.meta.dirname, "../../../docs/screenshots/post-launch/invoicing");
const BASE = "http://localhost:8000";

async function csrf(request: APIRequestContext): Promise<Record<string, string>> {
  await request.get("/api/v1/auth/csrf");
  const cookie = (await request.storageState()).cookies.find((c) => c.name === "mmh_csrftoken");
  return { "X-CSRFToken": cookie?.value ?? "", Referer: BASE };
}

async function post<T>(request: APIRequestContext, url: string, data: Record<string, unknown> = {}): Promise<T> {
  const res = await request.post(url, { headers: await csrf(request), data });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()) as T;
}

async function workOrderId(page: Page, q: string): Promise<string> {
  const res = (await (await page.request.get(`/api/v1/work-orders?scope=all&q=${encodeURIComponent(q)}`)).json()) as { results: { id: string }[] };
  return res.results[0]?.id ?? "";
}

async function invoiceId(page: Page, number: string): Promise<string> {
  const res = (await (await page.request.get(`/api/v1/parts-invoices?status=all&q=${number}`)).json()) as { results: { id: string; invoice_number: string }[] };
  return res.results.find((i) => i.invoice_number === number)?.id ?? "";
}

async function partId(page: Page, number: string): Promise<string> {
  const res = (await (await page.request.get(`/api/v1/parts?q=${number}`)).json()) as { results: { id: string; part_number: string }[] };
  return res.results.find((p) => p.part_number === number)?.id ?? "";
}

/** A finished job with a held part, invoiced: made once for the "invoiced" shots. */
let invoicedWo = "";
async function invoicedWorkOrder(browser: import("@playwright/test").Browser): Promise<string> {
  if (invoicedWo) return invoicedWo;
  const ctx = await browser.newContext({ storageState: authFile("admin") });
  const r = ctx.request;
  const tag = Date.now().toString().slice(-6);
  const part = await post<{ id: string }>(r, "/api/v1/parts", {
    manufacturer: "Hyundai",
    part_number: `SHOT-${tag}`,
    description: "Brake shoe set",
    list_price: "86.40",
    cost: "51.00",
  });
  await post(r, "/api/v1/stock-movements/count", { part: part.id, counted: "4" });
  const units = (await (await r.get("/api/v1/units?scope=all&q=HHKHFV30K00057")).json()) as { results: { id: string }[] };
  const wo = await post<{ id: string }>(r, "/api/v1/work-orders", { unit: units.results[0]?.id, complaint: "Brakes pull to the left." });
  await post(r, "/api/v1/stock-movements/issue", { part: part.id, work_order: wo.id, quantity: "1" });
  const mechanics = (await (await r.get("/api/v1/work-orders/mechanics")).json()) as { id: string }[];
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  await post(r, `/api/v1/work-orders/${wo.id}/labor`, { mechanic: mechanics[0]?.id, hours: "2.5", work_date: today, description: "Replaced brake shoes, adjusted" });
  const patch = await r.patch(`/api/v1/work-orders/${wo.id}`, { headers: await csrf(r), data: { correction: "Replaced brake shoes both sides; adjusted and road tested." } });
  expect(patch.ok()).toBeTruthy();
  await post(r, `/api/v1/work-orders/${wo.id}/status`, { status: "completed" });
  await post(r, `/api/v1/work-orders/${wo.id}/final-invoice`, { tax_exempt: false, invoice_date: today });
  await ctx.close();
  invoicedWo = wo.id;
  return wo.id;
}

for (const viewport of Object.keys(VIEWPORTS) as Viewport[]) {
  for (const theme of THEMES) {
    test.describe(`${viewport} ${theme}`, () => {
      const shot = shooter(OUT, viewport, theme);

      test("final invoice on a work order", async ({ browser }) => {
        // Ready: the completed 250-hour service with its oil filter held.
        const office = await newPage(browser, viewport, theme, authFile("parts"));
        const ready = await workOrderId(office, "250-hour service");
        await office.goto(`/service/${ready}`);
        const card = office.locator("#final-invoice");
        await expect(card.getByText("Ready to invoice.")).toBeVisible();
        await expect(office.locator("#parts-used").getByText("Held for this job")).toBeVisible();
        await shot(office, "work-order-ready-to-invoice");
        await card.scrollIntoViewIfNeeded();
        await card.getByRole("button", { name: "Make final invoice" }).click();
        await expect(office.getByRole("alertdialog")).toBeVisible();
        await shot(office, "final-invoice-confirm", false);
        await office.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();

        // Not ready: still open, and parts ordered for it haven't all arrived.
        const waiting = await workOrderId(office, "Mast chatters");
        await office.goto(`/service/${waiting}`);
        await expect(office.locator("#final-invoice").getByText("Complete the work order first.")).toBeVisible();
        await expect(office.locator("#final-invoice")).toContainText("still to come");
        await shot(office, "work-order-not-ready");

        // Loading and error states of the card.
        await office.route("**/final-invoice*", async () => {
          await new Promise(() => undefined);
        });
        await office.reload();
        await expect(office.locator("#final-invoice")).toBeVisible();
        await office.locator("#final-invoice").scrollIntoViewIfNeeded();
        await office.screenshot({ path: `${OUT}/final-invoice-loading-${viewport}-${theme}.png`, animations: "disabled" });
        await office.unroute("**/final-invoice*");
        await office.route("**/final-invoice*", (route) => route.fulfill({ status: 500, body: "" }));
        await office.reload();
        await expect(office.getByText("Couldn't load the final invoice.")).toBeVisible({ timeout: 15_000 });
        await office.locator("#final-invoice").scrollIntoViewIfNeeded();
        await shot(office, "final-invoice-error", false);
        await office.context().close();

        // Invoiced: download for QuickBooks; locked.
        const id = await invoicedWorkOrder(browser);
        const admin = await newPage(browser, viewport, theme, authFile("admin"));
        await admin.goto(`/service/${id}`);
        await expect(admin.locator("#final-invoice").getByText(/Invoiced to/)).toBeVisible();
        await shot(admin, "work-order-invoiced");
        await admin.locator("#final-invoice").getByRole("button", { name: "Void" }).click();
        await admin.getByRole("dialog").getByLabel("Why").fill("Labor rate was wrong");
        await shot(admin, "final-invoice-void-dialog", false);
        await admin.getByRole("dialog").getByRole("button", { name: "Keep it" }).click();
        await admin.context().close();
      });

      test("adding a part holds it", async ({ browser }) => {
        const mech = await newPage(browser, viewport, theme, authFile("service"));
        const id = await workOrderId(mech, "Hydraulic leak");
        await mech.goto(`/service/${id}`);
        await mech.locator("#parts-used").getByRole("button", { name: "Add part" }).click();
        const dialog = mech.getByRole("dialog");
        await dialog.getByLabel("Part").fill("BL-634");
        await expect(dialog.getByRole("option", { name: /BL-634/ })).toContainText("held");
        await shot(mech, "add-part-held", false);
        await mech.keyboard.press("Escape");
        await mech.context().close();

        const parts = await newPage(browser, viewport, theme, authFile("parts"));
        await parts.goto(`/parts/${await partId(parts, "BL-634")}`);
        await expect(parts.locator("#stock")).toContainText("held for work orders");
        await shot(parts, "part-held-available");
        await parts.context().close();
      });

      test("supplier invoice lines for a work order", async ({ browser }) => {
        const page = await newPage(browser, viewport, theme, authFile("parts"));
        await page.goto(`/parts/invoices/${await invoiceId(page, "HMA-558812")}`);
        const line1 = page.getByRole("listitem", { name: "Line 1" });
        await expect(line1.getByLabel("For work order (optional)")).toBeVisible();
        await line1.getByLabel("For work order (optional)").scrollIntoViewIfNeeded();
        await shot(page, "invoice-line-work-order", false);

        await page.goto(`/parts/invoices/${await invoiceId(page, "HMA-558790")}`);
        await expect(page.getByRole("link", { name: /^WO-\d+$/ }).first()).toBeVisible();
        await shot(page, "invoice-backorder-for-work-order");
        await page.getByRole("button", { name: "Change", exact: true }).first().click();
        await expect(page.getByRole("dialog").getByLabel("For work order")).toBeVisible();
        await shot(page, "invoice-line-change-work-order-dialog", false);
        await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
        await page.context().close();
      });

      test("QuickBooks settings, system health", async ({ browser }) => {
        const admin = await newPage(browser, viewport, theme, authFile("admin"));
        await admin.goto("/admin/quickbooks");
        await expect(admin.getByLabel("Labor rate ($ per hour)")).toBeVisible();
        await shot(admin, "quickbooks-settings");
        await admin.getByLabel("Labor rate ($ per hour)").fill("-5");
        await admin.getByRole("button", { name: "Save" }).click();
        await expect(admin.getByText(/greater than or equal to 0|Ensure this value/)).toBeVisible();
        await shot(admin, "quickbooks-settings-error");

        // System health: the worker as it is here (no worker running), and running.
        await admin.goto("/");
        await expect(admin.getByText("Background worker")).toBeVisible();
        await admin.getByText("System health").scrollIntoViewIfNeeded();
        await shot(admin, "system-health-worker-not-running", false);
        await admin.route("**/api/v1/admin/health", async (route) => {
          const res = await route.fetch();
          const json = (await res.json()) as Record<string, unknown>;
          await route.fulfill({ json: { ...json, worker: { last_seen: new Date().toISOString(), running: true, oldest_waiting: null }, jobs: {} } });
        });
        await admin.reload();
        await expect(admin.getByText("Running", { exact: true })).toBeVisible();
        await admin.getByText("System health").scrollIntoViewIfNeeded();
        await shot(admin, "system-health-worker-running", false);
        await admin.context().close();
      });

      test("add customer form", async ({ browser }) => {
        const page = await newPage(browser, viewport, theme, authFile("sales"));
        await page.goto("/customers");
        await page.getByRole("button", { name: "Add customer" }).first().click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Business name").fill("Dover Foxcroft Feed & Grain");
        await dialog.getByLabel("Contact first name (optional)").fill("Tracie");
        await dialog.getByLabel("Contact last name (optional)").fill("Pelletier");
        await shot(page, "customer-form-business", false);
        await dialog.getByLabel("Type").selectOption("individual");
        await dialog.getByRole("button", { name: "Add customer" }).click();
        await expect(dialog.getByText("Enter their first name.")).toBeVisible();
        await shot(page, "customer-form-individual-errors", false);
        await dialog.getByLabel("First name", { exact: true }).fill("Rene");
        await dialog.getByLabel("Last name", { exact: true }).fill("Gagnon");
        await shot(page, "customer-form-individual", false);
        await page.context().close();
      });

      test("unit without a photo", async ({ browser }) => {
        const page = await newPage(browser, viewport, theme, authFile("sales"));
        const serial = `SHOT-NOPHOTO-${viewport}-${theme}`;
        let found = (await (await page.request.get(`/api/v1/units?scope=all&q=${serial}`)).json()) as { results: { id: string }[] };
        if (found.results.length === 0) {
          await post(page.request, "/api/v1/units", { make: "Hyundai", model: "50B-9", serial_number: serial, condition: "new", year: 2026 });
          found = (await (await page.request.get(`/api/v1/units?scope=all&q=${serial}`)).json()) as { results: { id: string }[] };
        }
        await page.goto(`/units?scope=all&q=${serial}`);
        await expect(page.getByRole("img", { name: /no photo yet/ }).first()).toBeVisible();
        await shot(page, "units-no-photo", false);
        await page.goto(`/units/${found.results[0]?.id ?? ""}`);
        await expect(page.getByRole("img", { name: /no photo yet/ }).first()).toBeVisible();
        await shot(page, "unit-no-photo", false);
        await page.context().close();
      });
    });
  }
}
