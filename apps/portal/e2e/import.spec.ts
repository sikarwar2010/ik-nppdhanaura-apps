/**
 * Ward workbook import on a disposable database (it adds Ward 11 to it).
 * Set E2E_IMPORT=1 to run it, with the same admin settings as the other specs.
 */
import path from "node:path"
import { fileURLToPath } from "node:url"

import AxeBuilder from "@axe-core/playwright"
import { expect, test } from "@playwright/test"

import { admin, login } from "./helpers/admin"

const WARD_11 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../fixtures/gis/ward-11-gis.xlsx")

test.skip(!admin || !process.env.E2E_IMPORT, "Needs E2E_IMPORT=1 and a disposable database")

test("the dry run is shown before anything is saved, then the summary", async ({ page }) => {
  test.setTimeout(120_000)
  await login(page)
  const report = async () => {
    await page.goto("/surveys/import")
    await page.locator("input[type=file]").setInputFiles(WARD_11)
    await page.getByRole("button", { name: /Upload/i }).first().click()
    await expect(page.getByText("Nothing has been saved.", { exact: false })).toBeVisible({ timeout: 60_000 })
  }
  const tile = (label: string) => page.locator("dl > div").filter({ hasText: label }).locator("dd")

  await report()
  await expect(tile("Records in the file")).toHaveText("1,390")
  await expect(tile("Rejected")).toHaveText("6")
  await expect(page.getByRole("row", { name: /^641 Rejected/ })).toBeVisible()
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([])

  const start = page.getByRole("button", { name: /^Import [\d,]+ records$/ })
  if (await start.isVisible()) {
    await start.click()
    await expect(page.getByRole("columnheader", { name: "In the portal now" })).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole("row", { name: /^Ward 11/ })).toContainText("1,384")
  }

  // The same file again has nothing left to do.
  await report()
  await expect(tile("Already the same")).toHaveText("1,384")
  await expect(page.getByRole("button", { name: /Nothing to import/ })).toBeDisabled()
})
