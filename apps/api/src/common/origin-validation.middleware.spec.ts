import type { NextFunction, Request, Response } from "express"

import {
  isAtomGatewayPath,
  OriginValidationMiddleware,
} from "./origin-validation.middleware"

describe("isAtomGatewayPath", () => {
  it("matches Atom callback and return routes", () => {
    expect(isAtomGatewayPath("/api/v1/payments/gateway/callback")).toBe(true)
    expect(isAtomGatewayPath("/api/v1/payments/gateway/return")).toBe(true)
  })

  it("does not match staff payment APIs", () => {
    expect(isAtomGatewayPath("/api/v1/payments/online")).toBe(false)
    expect(isAtomGatewayPath("/api/v1/payments/123/refund")).toBe(false)
  })
})

describe("OriginValidationMiddleware behind Traefik + portal BFF", () => {
  const originalCors = process.env.CORS_ORIGIN
  const originalNodeEnv = process.env.NODE_ENV

  beforeEach(() => {
    process.env.NODE_ENV = "production"
    process.env.CORS_ORIGIN =
      "https://portal.nppdhanaura.in,https://nppdhanaura.in"
  })

  afterAll(() => {
    process.env.CORS_ORIGIN = originalCors
    process.env.NODE_ENV = originalNodeEnv
  })

  function run(headers: Record<string, string>, method = "POST") {
    const req = {
      method,
      path: "/api/v1/auth/login",
      originalUrl: "/api/v1/auth/login",
      // Internal hop: portal -> http://nppdhanaura-api:4000
      headers: {
        host: "nppdhanaura-api:4000",
        "content-type": "application/json",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "portal.nppdhanaura.in",
        ...headers,
      },
    } as unknown as Request
    const res = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code
        return this
      },
      json(body: unknown) {
        this.body = body
        return this
      },
    }
    const next = jest.fn() as unknown as NextFunction
    new OriginValidationMiddleware().use(req, res as unknown as Response, next)
    return { res, next: next as unknown as jest.Mock }
  }

  it("accepts the HTTPS portal origin despite the internal HTTP host", () => {
    const { next, res } = run({ origin: "https://portal.nppdhanaura.in" })
    expect(next).toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
  })

  it("accepts the citizen website origin and a Referer-only request", () => {
    expect(run({ origin: "https://nppdhanaura.in" }).next).toHaveBeenCalled()
    expect(
      run({ referer: "https://portal.nppdhanaura.in/login?next=/dashboard" })
        .next
    ).toHaveBeenCalled()
  })

  it("accepts the real portal origin when CORS_ORIGIN still lists the one-p host", () => {
    process.env.CORS_ORIGIN =
      "https://portal.npdhanaura.in,https://nppdhanaura.in"
    const { next, res } = run({ origin: "https://portal.nppdhanaura.in" })
    expect(next).toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
  })

  it("rejects the misspelt single-p host and foreign origins", () => {
    for (const origin of [
      "https://portal.npdhanaura.in",
      "http://portal.nppdhanaura.in",
      "https://evil.example",
    ]) {
      const { next, res } = run({ origin })
      expect(next).not.toHaveBeenCalled()
      expect(res.statusCode).toBe(403)
      expect(res.body).toMatchObject({ error: { code: "INVALID_ORIGIN" } })
    }
  })

  it("does not trust X-Forwarded-Host in place of Origin", () => {
    const { next } = run({
      origin: "https://evil.example",
      "x-forwarded-host": "portal.nppdhanaura.in",
    })
    expect(next).not.toHaveBeenCalled()
  })

  it("ignores safe methods", () => {
    expect(
      run({ origin: "https://evil.example" }, "GET").next
    ).toHaveBeenCalled()
  })
})
