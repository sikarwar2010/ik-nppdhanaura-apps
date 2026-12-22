import assert from "node:assert/strict"
import { test } from "node:test"

import { checkPayment, normalizeAmount, outcomeUnknown, taxKindOf, type PayBucket } from "./counter-payment"

const none: Record<PayBucket, string> = { propertyTax: "", waterTax: "", drainageTax: "", charges: "", historical: "" }
const due: Record<PayBucket, string> = { propertyTax: "2400.00", waterTax: "1800.00", drainageTax: "0.00", charges: "0.00", historical: "0.00" }
const check = (typed: Partial<typeof none>, rest: Partial<Parameters<typeof checkPayment>[0]> = {}) =>
  checkPayment({
    typed: { ...none, ...typed },
    outstanding: due,
    paymentMode: "CASH",
    reference: "",
    paymentDate: "2026-12-20",
    paymentTime: "",
    today: "2026-12-20",
    now: "11:30",
    ...rest,
  })

test("₹2,400 property and ₹1,000 water make one combined payment of ₹3,400", () => {
  const result = check({ propertyTax: "2400", waterTax: "1000" })
  assert.equal(result.valid, true)
  assert.equal(result.amount, "3400.00")
  assert.deepEqual(result.parts, { propertyTax: "2400.00", waterTax: "1000.00" })
  assert.equal(taxKindOf(result.parts), "COMBINED")
})

test("the kind of payment follows from what was typed", () => {
  assert.equal(taxKindOf(check({ propertyTax: "1" }).parts), "PROPERTY_TAX")
  assert.equal(taxKindOf(check({ waterTax: "1", propertyTax: "0" }).parts), "WATER_TAX")
})

test("an amount above one tax is refused even when the total is owed", () => {
  const result = check({ waterTax: "1800.01" })
  assert.equal(result.valid, false)
  assert.match(result.partErrors.waterTax ?? "", /not moved between taxes/)
})

test("accepts amounts the way clerks write them", () => {
  assert.equal(normalizeAmount("₹ 2,400.50"), "2400.50")
  assert.equal(normalizeAmount("२४००"), "2400")
  for (const bad of ["-5", "1.234", "abc", "1e3"]) {
    assert.equal(check({ propertyTax: bad }).valid, false, bad)
  }
})

test("needs an amount, a reference for non-cash, and no future time", () => {
  assert.ok(check({}).errors.amount)
  assert.ok(check({ propertyTax: "1" }, { paymentMode: "CHEQUE" }).errors.reference)
  assert.ok(check({ propertyTax: "1" }, { paymentDate: "2026-12-21" }).errors.paymentDate)
  assert.ok(check({ propertyTax: "1" }, { paymentTime: "11:31" }).errors.paymentTime)
  assert.equal(check({ propertyTax: "1" }, { paymentTime: "11:30" }).valid, true)
})

test("only a lost answer is treated as unknown", () => {
  for (const status of [0, 500, 502, 504]) assert.equal(outcomeUnknown({ status }), true)
  for (const status of [400, 403, 409, 422]) assert.equal(outcomeUnknown({ status }), false)
  assert.equal(outcomeUnknown(null), true)
})
