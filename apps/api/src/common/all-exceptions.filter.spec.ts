import { HttpStatus, InternalServerErrorException, ServiceUnavailableException } from "@nestjs/common"

import { AllExceptionsFilter } from "./all-exceptions.filter"

function run(exception: unknown) {
  const json = jest.fn()
  const res = { status: jest.fn(() => ({ json })) }
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => ({ method: "POST", url: "/x", requestId: "r1" }),
    }),
  }
  new AllExceptionsFilter().catch(exception, host as never)
  return { status: (res.status.mock.calls[0] as unknown[])[0], body: json.mock.calls[0][0] }
}

describe("AllExceptionsFilter in production", () => {
  const saved = process.env.NODE_ENV
  beforeAll(() => {
    process.env.NODE_ENV = "production"
  })
  afterAll(() => {
    process.env.NODE_ENV = saved
  })

  it("keeps the code and message of a deliberate 503", () => {
    const { status, body } = run(
      new ServiceUnavailableException({
        code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
        message: "Online payment is currently unavailable. Please pay at the Nagar Palika office.",
      })
    )
    expect(status).toBe(HttpStatus.SERVICE_UNAVAILABLE)
    expect(body.error).toMatchObject({
      code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
      message: "Online payment is currently unavailable. Please pay at the Nagar Palika office.",
    })
  })

  it("still masks a 503 without an explicit code", () => {
    expect(run(new ServiceUnavailableException("redis socket closed")).body.error).toMatchObject({
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred",
    })
  })

  it("still masks a 503 whose message looks internal", () => {
    const { body } = run(new ServiceUnavailableException({ code: "X", message: "postgres ECONNREFUSED" }))
    expect(body.error).toMatchObject({ code: "INTERNAL_ERROR", message: "An unexpected error occurred" })
  })

  it("still masks 500s and plain errors", () => {
    expect(run(new InternalServerErrorException({ code: "SECRET", message: "boom" })).body.error).toMatchObject({
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred",
    })
    expect(run(new Error("db password wrong")).body.error.message).toBe("An unexpected error occurred")
  })
})
