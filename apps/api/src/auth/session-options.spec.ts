import {
  assertTrustedOrigin,
  isTrustedOrigin,
  normalizeOrigin,
  parseOriginList,
  resolvePublicAppUrl,
  resolveSessionSecret,
  resolveTrustedOrigins,
  resolveUseSecureCookies,
} from "./session-options"

describe("session-options", () => {
  const originalEnv = process.env

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: "development",
      PUBLIC_APP_URL: "http://localhost:3000",
      CORS_ORIGIN: "http://localhost:3000,http://localhost:3001",
      SESSION_SECRET: "x".repeat(32),
    }
  })

  afterEach(() => {
    process.env = originalEnv
  })

  it("resolves trusted portal origins", () => {
    expect(resolveTrustedOrigins()).toEqual([
      "http://localhost:3000",
      "http://localhost:3001",
      "http://127.0.0.1:3000",
      "http://127.0.0.1:3001",
    ])
    expect(resolvePublicAppUrl()).toBe("http://localhost:3000")
    expect(resolveUseSecureCookies()).toBe(false)
  })

  it("trusts the loopback portal origin used on Windows", () => {
    expect(isTrustedOrigin("http://127.0.0.1:3000")).toBe(true)
    expect(() => assertTrustedOrigin("http://127.0.0.1:3000")).not.toThrow()
  })

  it("uses secure cookies when portal URL is https", () => {
    process.env.PUBLIC_APP_URL = "https://portal.example.com"
    expect(resolveUseSecureCookies()).toBe(true)
  })

  describe("production origins", () => {
    beforeEach(() => {
      process.env.NODE_ENV = "production"
      process.env.CORS_ORIGIN =
        "https://portal.nppdhanaura.in, https://nppdhanaura.in/"
    })

    it("accepts the exact portal and website origins", () => {
      expect(isTrustedOrigin("https://portal.nppdhanaura.in")).toBe(true)
      expect(isTrustedOrigin("https://nppdhanaura.in")).toBe(true)
      expect(() =>
        assertTrustedOrigin("https://portal.nppdhanaura.in")
      ).not.toThrow()
    })

    it("normalizes case, default port and trailing slash", () => {
      expect(isTrustedOrigin("https://PORTAL.nppdhanaura.in:443/")).toBe(true)
    })

    it("rejects look-alike, http, sub-domain and null origins", () => {
      expect(isTrustedOrigin("https://portal.npdhanaura.in")).toBe(false)
      expect(isTrustedOrigin("http://portal.nppdhanaura.in")).toBe(false)
      expect(isTrustedOrigin("https://evil.portal.nppdhanaura.in")).toBe(false)
      expect(isTrustedOrigin("https://portal.nppdhanaura.in.evil.com")).toBe(
        false
      )
      expect(isTrustedOrigin("null")).toBe(false)
      expect(() => assertTrustedOrigin("https://evil.example")).toThrow()
    })

    it("allows a missing Origin (CSRF guard still applies)", () => {
      expect(() => assertTrustedOrigin(undefined)).not.toThrow()
    })

    it("trusts the real portal host when CORS_ORIGIN still lists the one-p typo", () => {
      process.env.CORS_ORIGIN =
        "https://portal.npdhanaura.in,https://nppdhanaura.in"
      expect(isTrustedOrigin("https://portal.nppdhanaura.in")).toBe(true)
      expect(isTrustedOrigin("https://nppdhanaura.in")).toBe(true)
      expect(isTrustedOrigin("https://www.nppdhanaura.in")).toBe(true)
      expect(() =>
        assertTrustedOrigin("https://portal.nppdhanaura.in")
      ).not.toThrow()
    })

    it("still rejects http and foreign origins when CORS_ORIGIN is stale", () => {
      process.env.CORS_ORIGIN =
        "https://portal.npdhanaura.in,https://nppdhanaura.in"
      expect(isTrustedOrigin("http://portal.nppdhanaura.in")).toBe(false)
      expect(isTrustedOrigin("https://evil.example")).toBe(false)
      expect(() => assertTrustedOrigin("https://evil.example")).toThrow()
    })
  })

  it("never trusts wildcards, paths or credentials in CORS_ORIGIN", () => {
    const parsed = parseOriginList(
      "*,https://*.example.in,https://a.example.in/login,https://u:p@b.example.in,https://ok.example.in"
    )
    expect(parsed.origins).toEqual(["https://ok.example.in"])
    expect(parsed.invalid).toHaveLength(4)
    expect(normalizeOrigin("ftp://x.example.in")).toBeUndefined()
  })

  it("requires a long session secret", () => {
    delete process.env.SESSION_SECRET
    delete process.env.BETTER_AUTH_SECRET
    expect(() => resolveSessionSecret()).toThrow(/SESSION_SECRET/)
  })
})
