import assert from "node:assert/strict"
import { test } from "node:test"

import { safeNextPath } from "./safe-next"

test("returns to the page the user was on", () => {
  assert.equal(
    safeNextPath("/collections/ledger?surveyId=abc"),
    "/collections/ledger?surveyId=abc"
  )
})

test("never leaves the portal", () => {
  for (const raw of [
    "https://evil.example/x",
    "//evil.example/x",
    "/\\evil.example",
    "/\t/evil.example",
    "javascript:alert(1)",
    "",
    null,
  ]) {
    assert.equal(safeNextPath(raw), "/dashboard", String(raw))
  }
})

test("does not loop back to login or into the API", () => {
  assert.equal(safeNextPath("/login?next=/x"), "/dashboard")
  assert.equal(safeNextPath("/api/v1/auth/logout"), "/dashboard")
  assert.equal(safeNextPath("/"), "/dashboard")
})
