import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import type { Cookie, Page } from "@playwright/test"

/** The seeded local admin: E2E_ADMIN_EMAIL/PASSWORD, or apps/api/.env. */
function seedAdmin(): { email: string; password: string } | null {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../api/.env")
  const env: Record<string, string> = Object.fromEntries(
    (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "")
      .split(/\r?\n/)
      .filter((line) => /^[A-Z_]+=/.test(line))
      .map((line) => {
        const i = line.indexOf("=")
        return [line.slice(0, i), line.slice(i + 1).replace(/^["']|["']$/g, "")]
      })
  )
  const email = process.env.E2E_ADMIN_EMAIL ?? env.SEED_ADMIN_EMAIL
  const password = process.env.E2E_ADMIN_PASSWORD ?? env.SEED_ADMIN_PASSWORD
  return email && password ? { email, password } : null
}

export const admin = seedAdmin()

export async function fillLogin(page: Page, password = admin!.password) {
  await page.locator("#email").fill(admin!.email)
  await page.locator("#password").fill(password)
  await page.locator('button[type="submit"]').click()
}

let session: Cookie[] | null = null

/** Signs in once for each worker: the API allows 20 sign-ins a minute from one address. */
export async function login(page: Page) {
  if (session) {
    await page.context().addCookies(session)
    return
  }
  await page.goto("/login")
  await fillLogin(page)
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 })
  session = await page.context().cookies()
}
