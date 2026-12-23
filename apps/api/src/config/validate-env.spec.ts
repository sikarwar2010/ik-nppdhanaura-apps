import { assertRequiredEnv } from "./validate-env"

describe("assertRequiredEnv", () => {
  const baseProdEnv: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://u:p@postgres:5432/chhata?schema=public",
    SESSION_SECRET: "x".repeat(32),
    REDIS_URL: "redis://:secret@redis:6379",
    PUBLIC_APP_URL: "https://portal.example.com",
    CORS_ORIGIN: "https://portal.example.com,https://www.example.com",
    STORAGE_DIR: "/app/uploads",
    SEED_ADMIN_EMAIL: "admin@example.com",
    SEED_ADMIN_PASSWORD: "strong-pass-1",
  }

  it("passes when production env is complete", () => {
    expect(() =>
      assertRequiredEnv({ env: baseProdEnv, includeSeedAdmin: true })
    ).not.toThrow()
  })

  it("lists missing production variables", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          NODE_ENV: "production",
          DATABASE_URL: "postgresql://u:p@postgres:5432/chhata",
        },
        includeSeedAdmin: true,
      })
    ).toThrow(/SESSION_SECRET/)
  })

  it("rejects sandbox payment provider in production", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          ...baseProdEnv,
          PAYMENT_PROVIDER: "sandbox",
        },
        includeSeedAdmin: true,
      })
    ).toThrow(/PAYMENT_PROVIDER/)
  })

  it("requires DATABASE_URL in all environments", () => {
    expect(() =>
      assertRequiredEnv({
        env: { NODE_ENV: "development" },
      })
    ).toThrow(/DATABASE_URL/)
  })

  it("requires REDIS_URL in all environments", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          NODE_ENV: "development",
          DATABASE_URL: "postgresql://u:p@localhost:5433/chhata",
          SESSION_SECRET: "x".repeat(32),
        },
      })
    ).toThrow(/REDIS_URL/)
  })

  it("accepts redis://127.0.0.1:6380", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          NODE_ENV: "development",
          DATABASE_URL: "postgresql://u:p@127.0.0.1:5433/chhata",
          SESSION_SECRET: "x".repeat(32),
          REDIS_URL: "redis://127.0.0.1:6380",
        },
      })
    ).not.toThrow()
  })

  it("rejects a malformed REDIS_URL", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          NODE_ENV: "development",
          DATABASE_URL: "postgresql://u:p@127.0.0.1:5433/chhata",
          SESSION_SECRET: "x".repeat(32),
          REDIS_URL: "localhost:6380",
        },
      })
    ).toThrow(/REDIS_URL is malformed/)
  })

  it("rejects a DATABASE_URL broken by unencoded password characters", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          ...baseProdEnv,
          DATABASE_URL: "postgresql://u:pa#ss@postgres:5432/db?schema=public",
        },
      })
    ).toThrow(/DATABASE_URL is malformed/)
  })

  it("accepts a percent-encoded DATABASE_URL and REDIS_URL", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          ...baseProdEnv,
          DATABASE_URL: `postgresql://u:${encodeURIComponent("p@ss:/#?%")}@postgres:5432/db?schema=public`,
          REDIS_URL: `redis://:${encodeURIComponent("r@d:/#?%")}@redis:6379`,
        },
        includeSeedAdmin: true,
      })
    ).not.toThrow()
  })

  it("does not echo secrets in validation errors", () => {
    try {
      assertRequiredEnv({
        env: { ...baseProdEnv, REDIS_URL: "redis://:top#secret@redis:6379" },
      })
      throw new Error("expected failure")
    } catch (error) {
      expect(String(error)).toMatch(/REDIS_URL/)
      expect(String(error)).not.toMatch(/top|secret@/)
    }
  })

  it("requires CORS_ORIGIN to include the staff portal origin", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          ...baseProdEnv,
          PUBLIC_APP_URL: "https://portal.example.com",
          CORS_ORIGIN: "https://www.example.com",
        },
      })
    ).toThrow(/CORS_ORIGIN must include the staff portal origin/)
  })

  it("requires CORS_ORIGIN to include PUBLIC_WEB_URL when set", () => {
    expect(() =>
      assertRequiredEnv({
        env: { ...baseProdEnv, PUBLIC_WEB_URL: "https://citizen.example.com" },
      })
    ).toThrow(/PUBLIC_WEB_URL/)
  })

  it("rejects wildcard and http origins in production", () => {
    expect(() =>
      assertRequiredEnv({
        env: { ...baseProdEnv, CORS_ORIGIN: "https://portal.example.com,*" },
      })
    ).toThrow(/invalid: \*/)
    expect(() =>
      assertRequiredEnv({
        env: {
          ...baseProdEnv,
          CORS_ORIGIN: "https://portal.example.com,http://www.example.com",
        },
      })
    ).toThrow(/https:\/\/ in production/)
  })

  it("rejects the one-p portal host in production origins", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          ...baseProdEnv,
          PUBLIC_APP_URL: "https://portal.npdhanaura.in",
          CORS_ORIGIN:
            "https://portal.npdhanaura.in,https://www.example.com",
        },
      })
    ).toThrow(/portal\.nppdhanaura\.in/)
  })

  it("rejects an unreadable REQUEST_BODY_LIMIT", () => {
    expect(() =>
      assertRequiredEnv({
        env: { ...baseProdEnv, REQUEST_BODY_LIMIT: "lots" },
      })
    ).toThrow(/REQUEST_BODY_LIMIT/)
  })

  it("includes seed admin errors when requested", () => {
    expect(() =>
      assertRequiredEnv({
        env: {
          ...baseProdEnv,
          SEED_ADMIN_EMAIL: undefined,
          SEED_ADMIN_PASSWORD: undefined,
          SUPER_ADMIN_EMAIL: undefined,
          SUPER_ADMIN_PASSWORD: undefined,
        },
        includeSeedAdmin: true,
      })
    ).toThrow(/SEED_ADMIN_EMAIL/)
  })
})
