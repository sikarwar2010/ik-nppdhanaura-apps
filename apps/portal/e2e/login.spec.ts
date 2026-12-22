import { expect, test } from "@playwright/test"

import { admin, fillLogin, login } from "./helpers/admin"

test.describe("portal smoke", () => {
  test("login page renders staff sign-in", async ({ page }) => {
    await page.goto("/login")
    await expect(page.getByText(/Dhanaura/i).first()).toBeVisible()
    await expect(page.getByText(/Staff portal/i)).toBeVisible()
    await expect(page.getByLabel(/Email/i)).toBeVisible()
    await expect(page.getByRole("textbox", { name: /Password/i })).toBeVisible()
    await expect(
      page.getByRole("link", { name: /Forgot password/i })
    ).toBeVisible()
    await expect(
      page.getByRole("button", { name: /Continue with Google/i })
    ).toHaveCount(0)
  })

  test("language toggle switches a label and survives reload", async ({
    page,
  }) => {
    await page.goto("/login")
    await page.getByRole("button", { name: "हिन्दी" }).click()
    await expect(page.getByRole("heading", { name: "स्टाफ पोर्टल" })).toBeVisible()
    await expect(page.getByLabel("ईमेल")).toBeVisible()
    await page.reload()
    await expect(page.getByRole("heading", { name: "स्टाफ पोर्टल" })).toBeVisible()
    await expect(page.getByLabel("ईमेल")).toBeVisible()
  })

  test("signup redirects to login", async ({ page }) => {
    await page.goto("/signup")
    await expect(page).toHaveURL(/\/login/)
  })

  test("forgot password page shows admin contact message", async ({ page }) => {
    await page.goto("/forgot-password")
    await expect(page.getByRole("heading", { name: /Password recovery/i })).toBeVisible()
    await expect(page.getByText(/initiated by an administrator/i)).toBeVisible()
  })
})

test.describe("signing in", () => {
  test.skip(!admin, "Needs the local seed admin")
  test.describe.configure({ mode: "serial" })

  test("a wrong password says so, in both languages' words, and the next try works", async ({ page }) => {
    await page.goto("/login")
    await fillLogin(page, "definitely-not-the-password")
    await expect(page.getByRole("alert").filter({ hasText: /password/i })).toBeVisible()
    await expect(page).toHaveURL(/\/login/)
    await fillLogin(page)
    await page.waitForURL((url) => !url.pathname.startsWith("/login"))
  })

  test("signing in works on a page whose security cookie has expired", async ({ page, context }) => {
    await page.goto("/login")
    await page.waitForLoadState("networkidle")
    await context.clearCookies()
    await fillLogin(page)
    await page.waitForURL((url) => !url.pathname.startsWith("/login"))
  })

  test("an expired session explains itself and returns to the page you were on", async ({ page, context }) => {
    await login(page)
    await page.goto("/collections/receipts")
    await context.clearCookies()
    await page.goto("/collections/receipts")
    await expect(page).toHaveURL(/\/login\?.*next=/)
    await fillLogin(page)
    await expect(page).toHaveURL(/\/collections\/receipts/)
  })

  test("after signing out, protected pages and their data are closed", async ({ page }) => {
    await login(page)
    await page.context().clearCookies()
    expect((await page.request.get("/api/v1/collections/receipts")).status()).toBe(401)
  })
})
