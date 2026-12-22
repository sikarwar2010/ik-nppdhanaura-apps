import assert from "node:assert/strict"
import { test } from "node:test"

import { ApiError, formatApiError } from "./format-api-error"

test("shows the server's sentence without the request path", () => {
  const error = new ApiError(
    "TAX_OVERPAYMENT",
    "Water tax of ₹2000.01 is above the outstanding ₹2000.00. [400 POST /api/v1/collections]",
    400
  )
  assert.equal(
    formatApiError(error),
    "Water tax of ₹2000.01 is above the outstanding ₹2000.00."
  )
})

test("never shows an internal host name", () => {
  const error = new ApiError("API_UNAVAILABLE", "Cannot reach API at nppdhanaura-api:4000", 502)
  assert.doesNotMatch(formatApiError(error), /4000|nppdhanaura-api/)
})

test("an unexpected failure keeps a code to report", () => {
  assert.equal(
    formatApiError(new ApiError("INTERNAL_ERROR", "An unexpected error occurred", 500), "The payment was not recorded"),
    "The payment was not recorded (INTERNAL_ERROR)"
  )
})

test("a dropped connection is explained", () => {
  assert.match(formatApiError(new TypeError("Failed to fetch")), /not responding/)
})
