import "dotenv/config"

import { assertRequiredEnv } from "./config/validate-env"
import {
  describePaymentGatewayConfig,
  resolvePaymentGatewayConfig,
} from "./payments/payment-gateway-config"

try {
  assertRequiredEnv({ includeSeedAdmin: true })
  console.log("[startup] Environment validation passed.")
  // Informational only: gateway configuration never blocks startup.
  console.log(`[startup] ${describePaymentGatewayConfig(resolvePaymentGatewayConfig())}`)
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[startup] ${message}`)
  process.exit(1)
}
