import { PaymentStatus } from "@prisma/client"

import {
  describePaymentGatewayConfig,
  resolvePaymentGatewayConfig,
} from "./payment-gateway-config"
import { PaymentsService } from "./payments.service"

const atomCreds = {
  ATOM_MERCH_ID: "m",
  ATOM_PASSWORD: "p",
  ATOM_API_SECRET_KEY: "s",
  ATOM_AES_REQUEST_KEY: "k",
  ATOM_RESP_HASH_KEY: "h",
}

describe("resolvePaymentGatewayConfig", () => {
  it("defaults to disabled in production when PAYMENT_PROVIDER is unset", () => {
    const c = resolvePaymentGatewayConfig({ NODE_ENV: "production" })
    expect(c).toMatchObject({ mode: "disabled", onlinePaymentsEnabled: false, reason: "NOT_CONFIGURED" })
  })

  it("keeps the sandbox default for local development", () => {
    expect(resolvePaymentGatewayConfig({ NODE_ENV: "development" }).mode).toBe("sandbox")
  })

  it("honours an explicit disabled value", () => {
    for (const v of ["disabled", "none", "OFF"]) {
      expect(resolvePaymentGatewayConfig({ NODE_ENV: "production", PAYMENT_PROVIDER: v }).mode).toBe("disabled")
    }
  })

  it("enables atom only with complete credentials and explicit production URLs", () => {
    const missingUrls = resolvePaymentGatewayConfig({ NODE_ENV: "production", PAYMENT_PROVIDER: "atom", ...atomCreds })
    expect(missingUrls).toMatchObject({
      mode: "disabled",
      reason: "ATOM_CREDENTIALS_INCOMPLETE",
      missing: ["ATOM_BASE_URL", "ATOM_RETURN_URL", "ATOM_CALLBACK_URL"],
    })

    const live = resolvePaymentGatewayConfig({
      NODE_ENV: "production",
      PAYMENT_PROVIDER: "atom",
      ATOM_BASE_URL: "https://gateway.example",
      ATOM_RETURN_URL: "https://nppdhanaura.com/propertytax/payment/return",
      ATOM_CALLBACK_URL: "https://nppdhanaura.com/api/v1/payments/gateway/callback",
      ...atomCreds,
    })
    expect(live).toMatchObject({ mode: "atom", onlinePaymentsEnabled: true })
  })

  it("never falls back to sandbox when atom credentials are missing", () => {
    const c = resolvePaymentGatewayConfig({ NODE_ENV: "production", PAYMENT_PROVIDER: "atom" })
    expect(c.mode).toBe("disabled")
    expect(c.missing).toContain("ATOM_MERCH_ID")
  })

  it("treats unknown values as disabled", () => {
    expect(resolvePaymentGatewayConfig({ NODE_ENV: "production", PAYMENT_PROVIDER: "atomm" }).reason).toBe("UNKNOWN_PROVIDER")
  })

  it("describes the mode without secret values", () => {
    const text = describePaymentGatewayConfig(
      resolvePaymentGatewayConfig({ NODE_ENV: "production", PAYMENT_PROVIDER: "atom", ATOM_PASSWORD: "super-secret" })
    )
    expect(text).toContain("DISABLED")
    expect(text).not.toContain("super-secret")
  })
})

describe("PaymentsService with the gateway disabled", () => {
  const saved = { ...process.env }
  let prisma: Record<string, Record<string, jest.Mock>>
  let audit: { log: jest.Mock }
  let service: PaymentsService

  beforeEach(() => {
    process.env = { ...saved, NODE_ENV: "production" }
    delete process.env.PAYMENT_PROVIDER
    prisma = {
      payment: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
      paymentCallback: { findUnique: jest.fn(), upsert: jest.fn() },
      paymentTransaction: { create: jest.fn() },
    }
    audit = { log: jest.fn().mockResolvedValue(undefined) }
    service = new PaymentsService(prisma as never, audit as never, {} as never)
  })

  afterAll(() => {
    process.env = saved
  })

  it("reports online payments as unavailable", () => {
    expect(service.onlinePaymentsEnabled).toBe(false)
  })

  it("rejects an unverified 'success' callback without touching payments", async () => {
    const result = await service.handleCallback({ merchTxnId: "CHH-1", statusCode: "OTS0000", amount: "100" })
    expect(result).toMatchObject({ rejected: true, code: "PAYMENT_GATEWAY_DISABLED" })
    expect(prisma.payment.findFirst).not.toHaveBeenCalled()
    expect(prisma.payment.update).not.toHaveBeenCalled()
    expect(prisma.paymentCallback.upsert).not.toHaveBeenCalled()
  })

  it("refuses citizen payment initiation before creating any payment row", async () => {
    await expect(
      service.createCitizenOnline({ amount: 100, surveyId: "s", wardId: "w", payerMobile: "9999999999" })
    ).rejects.toMatchObject({ response: { code: "PAYMENT_GATEWAY_DISABLED" } })
    expect(prisma.payment.create).not.toHaveBeenCalled()
  })

  it("does not requery or modify historical payments", async () => {
    const historical = { id: "p1", merchTxnId: "CHH-OLD", status: PaymentStatus.PENDING }
    prisma.payment.findFirst.mockResolvedValue(historical)
    await expect(service.syncCitizenPaymentByMerchTxnId("CHH-OLD")).resolves.toBe(historical)
    expect(prisma.paymentTransaction.create).not.toHaveBeenCalled()
  })

  it("sends a gateway return back to the citizen site, not localhost, without Atom URLs", async () => {
    delete process.env.ATOM_RETURN_URL
    process.env.PUBLIC_WEB_URL = "https://nppdhanaura.com/"
    const result = await service.handleGatewayReturn({ merchTxnId: "CHH-9", statusCode: "OTS0000" })
    expect(result.redirectUrl).toBe("https://nppdhanaura.com/propertytax/payment/return?merchTxnId=CHH-9")
    expect(prisma.payment.update).not.toHaveBeenCalled()
  })
})
