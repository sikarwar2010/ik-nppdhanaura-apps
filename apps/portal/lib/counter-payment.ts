import { paiseToString, toPaise } from "./money-input"

export { paiseToString } from "./money-input"

export const PAY_BUCKETS = ["propertyTax", "waterTax", "drainageTax", "charges", "historical"] as const
export type PayBucket = (typeof PAY_BUCKETS)[number]
export type TaxKind = "PROPERTY_TAX" | "WATER_TAX" | "COMBINED"

/** Which kind of payment the typed amounts make. The clerk does not have to choose one. */
export function taxKindOf(parts: Partial<Record<PayBucket, string>>): TaxKind {
  const used = PAY_BUCKETS.filter((key) => parts[key])
  if (used.length === 1 && used[0] === "propertyTax") return "PROPERTY_TAX"
  if (used.length === 1 && used[0] === "waterTax") return "WATER_TAX"
  return "COMBINED"
}

/** What a clerk types: "2,400", "₹2400", "2400.5" or Hindi digits. */
export function normalizeAmount(raw: string): string {
  return raw
    .replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/[₹,\s]/g, "")
}

/**
 * Checks on the form, before the server is asked. The server repeats every one
 * of them and has the final say.
 */
export function checkPayment(input: {
  typed: Record<PayBucket, string>
  outstanding: Record<PayBucket, string>
  paymentMode: string
  reference: string
  paymentDate: string
  paymentTime: string
  today: string
  now: string
}): {
  valid: boolean
  amount: string
  parts: Partial<Record<PayBucket, string>>
  partErrors: Partial<Record<PayBucket, string>>
  errors: {
    amount?: string
    reference?: string
    paymentDate?: string
    paymentTime?: string
  }
} {
  const parts: Partial<Record<PayBucket, string>> = {}
  const partErrors: Partial<Record<PayBucket, string>> = {}
  let total = 0n
  for (const key of PAY_BUCKETS) {
    const text = normalizeAmount(input.typed[key])
    if (!text) continue
    const value = toPaise(text)
    if (value === null) {
      partErrors[key] = "Enter an amount such as 2400 or 2400.50"
      continue
    }
    const due = input.outstanding[key].startsWith("-") ? 0n : (toPaise(input.outstanding[key]) ?? 0n)
    if (value > due) {
      partErrors[key] = `More than the ₹${paiseToString(due)} due for this tax. Money is not moved between taxes.`
      continue
    }
    if (value === 0n) continue
    parts[key] = paiseToString(value)
    total += value
  }
  const errors: ReturnType<typeof checkPayment>["errors"] = {}
  const hasPartError = Object.keys(partErrors).length > 0
  if (!hasPartError && total === 0n) {
    errors.amount = "Enter the amount received / प्राप्त राशि भरें"
  }
  if (input.paymentMode !== "CASH" && !input.reference.trim()) {
    errors.reference = "Enter the cheque, draft, UPI or transfer number"
  }
  if (!input.paymentDate) errors.paymentDate = "Choose the payment date"
  else if (input.paymentDate > input.today) {
    errors.paymentDate = "The payment date cannot be in the future"
  }
  if (input.paymentTime && input.paymentDate === input.today && input.paymentTime > input.now) {
    errors.paymentTime = "The payment time cannot be later than now"
  }
  return {
    valid: !hasPartError && Object.keys(errors).length === 0,
    amount: paiseToString(total),
    parts,
    partErrors,
    errors,
  }
}

/**
 * True when the request may have been saved although no answer came back: the
 * connection dropped, or a gateway or server error hid the result. A refusal
 * (4xx) is a definite "not saved".
 */
export function outcomeUnknown(error: { status: number } | null): boolean {
  return error === null || error.status === 0 || error.status >= 500
}
