/**
 * Counter collection end-to-end on a disposable database. Seed one unpaid
 * property first and pass its survey ID:
 *
 *   DATABASE_URL=…/npdh_it pnpm --filter api exec tsx test/fixtures/seed-collection-e2e.ts
 *   E2E_COLLECTION_PROPERTY=<printed id> PLAYWRIGHT_BASE_URL=http://localhost:3100 \
 *     npx playwright test e2e/collections.spec.ts
 *
 * Posts real payments, so never point it at production.
 */
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

import { admin, login } from "./helpers/admin"

const propertyId = process.env.E2E_COLLECTION_PROPERTY
test.skip(!admin || !propertyId, "Needs local seed admin and E2E_COLLECTION_PROPERTY")
test.describe.configure({ mode: "serial" })

test.beforeEach(async ({ page }) => {
  await login(page)
})

let ledgerUrl = ""

async function openProperty(page: Page) {
  await page.goto("/collections")
  await page.getByLabel("Search property / संपत्ति खोजें").fill(propertyId!)
  const hits = page.getByRole("list", { name: "Matching properties" })
  await expect(hits.getByRole("button")).toHaveCount(1)
  await page.keyboard.press("Enter")
  await expect(page.getByRole("region", { name: "Consumer" })).toContainText(propertyId!)
}

test("keyboard only: ₹2,400 property + ₹1,000 of ₹1,800 water leaves ₹800 water", async ({ page }) => {
  await openProperty(page)
  const dues = page.getByRole("table", { name: /Dues for each tax/ })
  await expect(dues.getByRole("row", { name: /Property tax/ })).toContainText("₹2,400.00")
  await expect(dues.getByRole("row", { name: /Water tax/ })).toContainText("₹1,800.00")
  await expect(dues.getByRole("row", { name: /Total/ })).toContainText("₹4,200.00")

  const property = page.getByRole("textbox", { name: /Property tax/ })
  const water = page.getByRole("textbox", { name: /Water tax/ })

  // Nothing typed, then more than the water tax due: both stop before the server.
  await property.press("Enter")
  await expect(page.getByRole("alert").filter({ hasText: /amount/i })).toBeVisible()
  await water.fill("1800.01")
  await water.press("Enter")
  await expect(water).toHaveAttribute("aria-invalid", "true")
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await property.fill("2400")
  await water.fill("1000")
  await water.press("Enter")

  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("₹3,400.00")
  await expect(dialog.getByRole("listitem").filter({ hasText: "Property Tax" })).toContainText("₹0.00 left")
  await expect(dialog.getByRole("listitem").filter({ hasText: "Water Tax" })).toContainText("₹800.00 left")
  await dialog.getByRole("button", { name: /Record payment of ₹3,400.00/ }).press("Enter")

  await expect(page.getByText(/RCP-/).first()).toBeVisible()
  // Enter on the receipt screen prints it.
  await expect(page.getByRole("button", { name: /Print/ }).first()).toBeFocused()

  const ledger = page.getByRole("link", { name: /ledger/i }).last()
  ledgerUrl = (await ledger.getAttribute("href"))!
  expect(ledgerUrl).toContain("/collections/ledger?surveyId=")
})

test("ledger keeps each tax apart and agrees with the outstanding calculation", async ({ page }) => {
  await page.goto(ledgerUrl)
  await expect(page.getByText(/Ledger agrees with the outstanding calculation \(₹800.00\)/)).toBeVisible()
  const payment = page.getByRole("row", { name: /Payment \/ भुगतान/ })
  await expect(payment).toContainText("₹3,400.00")
  await expect(page.getByText(/Years still unpaid: 2193-2194 \(₹800.00\)/)).toBeVisible()
  await page.getByLabel("Tax", { exact: true }).selectOption("waterTax")
  await expect(page.getByRole("row", { name: /Payment \/ भुगतान/ })).toContainText("Water ₹1,000.00")

  const position = page.getByRole("region", { name: /Tax-wise position/ })
  await expect(position.getByRole("row", { name: /Property tax/ }).first()).toContainText("₹0.00")
  await expect(position.getByRole("row", { name: /Water tax/ }).first()).toContainText("₹800.00")
})

test("a tax already paid cannot be paid again", async ({ page }) => {
  await openProperty(page)
  const dues = page.getByRole("table", { name: /Dues for each tax/ })
  await expect(dues.getByRole("row", { name: /Property tax/ })).toContainText("Nothing due")
  await expect(page.getByRole("textbox", { name: /Property tax/ })).toHaveCount(0)
})

test("a reply lost on the network does not take the money twice", async ({ page }) => {
  await openProperty(page)
  await page.getByRole("textbox", { name: /Water tax/ }).fill("300")
  await page.getByRole("button", { name: /Review payment of ₹300.00/ }).click()
  const dialog = page.getByRole("dialog")

  // The server saves the payment, but the browser never hears about it.
  let lost = 0
  await page.route(/\/api\/v1\/collections$/, async (route) => {
    if (route.request().method() !== "POST" || lost > 0) return route.continue()
    lost += 1
    await route.fetch()
    await route.abort("connectionreset")
  })
  await dialog.getByRole("button", { name: /Record payment of ₹300.00/ }).click()
  await expect(dialog.getByText(/did not confirm whether this payment was saved/)).toBeVisible()
  expect(lost).toBe(1)
  await dialog.getByRole("button", { name: "Try again safely" }).click()
  await expect(page.getByText(/RCP-/).first()).toBeVisible()

  await page.goto(ledgerUrl)
  await expect(page.getByText(/Ledger agrees with the outstanding calculation \(₹500.00\)/)).toBeVisible()
  await expect(page.getByRole("row", { name: /Payment \/ भुगतान/ })).toHaveCount(2)
})

test("a cheque changes nothing until it clears, and can be cancelled if it bounces", async ({ page }) => {
  await openProperty(page)
  await page.getByRole("textbox", { name: /Water tax/ }).fill("500")
  await page.getByRole("radio", { name: /Cheque/ }).check()
  await page.getByRole("button", { name: /Review payment/ }).click()
  await expect(page.getByText(/reference/i).first()).toBeVisible()
  const number = `E2E${Date.now()}`
  await page.getByLabel(/Cheque \/ draft/).fill(number)
  await page.getByRole("button", { name: /Review payment/ }).click()
  await page.getByRole("dialog").getByRole("button", { name: /Record payment of ₹500.00/ }).click()
  await expect(page.getByText(/pending/i).first()).toBeVisible()

  await page.goto(ledgerUrl)
  await expect(page.getByText(/outstanding calculation \(₹500.00\)/)).toBeVisible()

  await page.goto("/collections/receipts")
  const row = page.getByRole("row").filter({ hasText: propertyId! }).filter({ hasText: "Not issued" }).first()
  await row.getByRole("button", { name: /Bounced/ }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("textbox").fill("Returned unpaid by the bank")
  await dialog.getByRole("button", { name: "Cancel the payment" }).click()
  await expect(page.getByText(/Cancelled. No balance was changed/)).toBeVisible()
  await page.goto(ledgerUrl)
  await expect(page.getByText(/outstanding calculation \(₹500.00\)/)).toBeVisible()
})

test("website sync shows the event from the posted payments and matches the ledger", async ({ page }) => {
  await page.goto("/collections/website-sync")
  await expect(page.getByRole("cell", { name: "Payment posted" }).first()).toBeVisible()
  await page.getByRole("button", { name: "Run check" }).click()
  await expect(page.getByText(/website figure matches the ledger/)).toBeVisible()
})

test("production reset opens for a Super Admin but stays off, and clears nothing", async ({ page }) => {
  await page.goto("/settings/production-reset")
  await expect(page.getByText(/final step is switched off/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Clear these test transactions" })).toBeDisabled()
})

test("year-end preview reconciles without closing anything", async ({ page }) => {
  await page.goto("/collections/year-end")
  await expect(page.getByRole("heading", { name: /Year-end carry-forward/ })).toBeVisible()
  await expect(page.getByText("Reconciles").first()).toBeVisible()
})

const PAGES = [
  "/collections",
  "/collections/online",
  "/collections/receipts",
  "/collections/dues",
  "/collections/year-end",
  "/collections/website-sync",
  "/settings/production-reset",
]

test("collection pages fit 360–1440 px without horizontal page scroll", async ({ page }) => {
  test.setTimeout(180_000) // 8 routes at 5 widths
  for (const width of [360, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const route of [...PAGES, ledgerUrl.replace(/^https?:\/\/[^/]+/, "")]) {
      await page.goto(route)
      await page.waitForLoadState("networkidle")
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow, `${route} at ${width}px`).toBeLessThanOrEqual(0)
    }
  }
})

test("accessibility: no serious or critical axe findings", async ({ page }) => {
  for (const route of [...PAGES, ledgerUrl.replace(/^https?:\/\/[^/]+/, "")]) {
    await page.goto(route)
    await page.waitForLoadState("networkidle")
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze()
    const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical")
    expect(
      serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`),
      route
    ).toEqual([])
  }
})
