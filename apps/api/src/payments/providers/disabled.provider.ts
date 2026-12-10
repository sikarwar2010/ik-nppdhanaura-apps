import { ServiceUnavailableException } from "@nestjs/common"

import type {
  CreatePaymentInput,
  CreatePaymentResult,
  PaymentGatewayProvider,
  RefundInput,
  RefundResult,
  RequeryInput,
  RequeryResult,
} from "./payment-provider"

export const PAYMENT_GATEWAY_DISABLED = "PAYMENT_GATEWAY_DISABLED"

/**
 * Used when no live gateway is configured. It never creates, confirms or
 * refunds anything, and never reports success.
 */
export class DisabledPaymentProvider implements PaymentGatewayProvider {
  readonly name = "disabled"

  async createPayment(_input: CreatePaymentInput): Promise<CreatePaymentResult> {
    throw new ServiceUnavailableException({
      code: PAYMENT_GATEWAY_DISABLED,
      message:
        "Online payment is currently unavailable. Please pay at the Nagar Palika office.",
    })
  }

  async requery(input: RequeryInput): Promise<RequeryResult> {
    return {
      statusCode: PAYMENT_GATEWAY_DISABLED,
      success: false,
      raw: { provider: "disabled", merchTxnId: input.merchTxnId },
    }
  }

  async refund(_input: RefundInput): Promise<RefundResult> {
    return {
      statusCode: PAYMENT_GATEWAY_DISABLED,
      success: false,
      raw: { provider: "disabled", message: "No live payment gateway is configured." },
    }
  }
}
