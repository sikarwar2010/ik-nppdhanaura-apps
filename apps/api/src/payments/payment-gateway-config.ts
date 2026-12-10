/**
 * Single source of truth for the online payment gateway mode.
 *
 *   PAYMENT_PROVIDER unset, production   -> disabled  (default: offline collection only)
 *   PAYMENT_PROVIDER unset, development  -> sandbox   (unchanged local behaviour)
 *   PAYMENT_PROVIDER=disabled|none|off   -> disabled
 *   PAYMENT_PROVIDER=atom                -> atom, ONLY when every required credential
 *                                           (and, in production, ATOM_BASE_URL,
 *                                           ATOM_RETURN_URL, ATOM_CALLBACK_URL) is
 *                                           present; otherwise disabled (never sandbox)
 *   PAYMENT_PROVIDER=sandbox             -> sandbox (rejected in production by validate-env)
 *   anything else                        -> disabled
 *
 * Gateway configuration never blocks API startup. A disabled gateway refuses
 * initiation and ignores gateway callbacks; it never simulates a payment.
 */
export type GatewayMode = "disabled" | "atom" | "sandbox"

export type DisabledReason =
  | "NOT_CONFIGURED"
  | "DISABLED"
  | "ATOM_CREDENTIALS_INCOMPLETE"
  | "UNKNOWN_PROVIDER"

export type PaymentGatewayConfig = {
  mode: GatewayMode
  /** True only for a fully configured live gateway (citizen online payments). */
  onlinePaymentsEnabled: boolean
  reason?: DisabledReason
  /** Names (never values) of missing Atom variables. */
  missing: string[]
}

const ATOM_REQUIRED = [
  "ATOM_MERCH_ID",
  "ATOM_PASSWORD",
  "ATOM_API_SECRET_KEY",
  "ATOM_AES_REQUEST_KEY",
  "ATOM_RESP_HASH_KEY",
] as const

const DISABLED_VALUES = new Set(["disabled", "none", "off", "false", "0"])

function disabled(reason: DisabledReason, missing: string[] = []): PaymentGatewayConfig {
  return { mode: "disabled", onlinePaymentsEnabled: false, reason, missing }
}

export function resolvePaymentGatewayConfig(
  env: NodeJS.ProcessEnv = process.env
): PaymentGatewayConfig {
  const requested = env.PAYMENT_PROVIDER?.trim().toLowerCase() ?? ""
  const production = env.NODE_ENV === "production"

  if (requested === "atom") {
    // Production must name its gateway and public return/callback URLs
    // explicitly (the code would otherwise default to Atom UAT / localhost).
    const required = production
      ? [...ATOM_REQUIRED, "ATOM_BASE_URL", "ATOM_RETURN_URL", "ATOM_CALLBACK_URL"]
      : [...ATOM_REQUIRED]
    const missing = required.filter((key) => !env[key]?.trim())
    if (missing.length > 0) return disabled("ATOM_CREDENTIALS_INCOMPLETE", missing)
    return { mode: "atom", onlinePaymentsEnabled: true, missing: [] }
  }

  if (requested === "sandbox") {
    return { mode: "sandbox", onlinePaymentsEnabled: false, missing: [] }
  }

  if (requested === "") {
    return production
      ? disabled("NOT_CONFIGURED")
      : { mode: "sandbox", onlinePaymentsEnabled: false, missing: [] }
  }

  if (DISABLED_VALUES.has(requested)) return disabled("DISABLED")
  return disabled("UNKNOWN_PROVIDER")
}

/** One-line, secret-free description for startup logs. */
export function describePaymentGatewayConfig(config: PaymentGatewayConfig): string {
  if (config.mode === "atom") return "Online payments: ENABLED (NTT Atom)"
  if (config.mode === "sandbox") return "Online payments: sandbox (development only)"
  const why: Record<DisabledReason, string> = {
    NOT_CONFIGURED: "PAYMENT_PROVIDER not set",
    DISABLED: "PAYMENT_PROVIDER=disabled",
    ATOM_CREDENTIALS_INCOMPLETE: `PAYMENT_PROVIDER=atom but missing ${config.missing.join(", ")}`,
    UNKNOWN_PROVIDER: "unrecognised PAYMENT_PROVIDER value",
  }
  return `Online payments: DISABLED (${why[config.reason ?? "DISABLED"]}). Offline collection is unaffected.`
}
