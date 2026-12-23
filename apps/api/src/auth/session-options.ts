/**
 * Portal-facing URL and cookie options for Nest-owned staff sessions.
 */

const DEFAULT_TRUSTED_ORIGINS = "http://localhost:3000,http://localhost:3001"
const DEFAULT_PUBLIC_APP_URL = "http://localhost:3000"

/** Always trusted in non-production so localhost and Windows 127.0.0.1 both work. */
const DEVELOPMENT_CANONICAL_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:3001",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001",
] as const

/**
 * Always trusted in production. A stale PUBLIC_PORTAL_URL (one-p host) must
 * not lock staff out of the real portal at portal.nppdhanaura.in.
 */
const PRODUCTION_CANONICAL_ORIGINS = [
  "https://portal.nppdhanaura.in",
  "https://nppdhanaura.in",
  "https://www.nppdhanaura.in",
] as const

/**
 * Canonical form of a browser origin: lower-case scheme and host, default
 * port dropped, no trailing slash. Returns undefined for anything that is
 * not a bare http(s) origin (paths, query strings, wildcards, `null`, ...).
 */
export function normalizeOrigin(
  value: string | undefined | null
): string | undefined {
  const raw = value?.trim()
  if (!raw || raw.includes("*")) return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
  if (url.username || url.password || url.search || url.hash) return undefined
  if (url.pathname !== "/" && url.pathname !== "") return undefined
  return url.origin
}

export type ParsedOriginList = {
  origins: string[]
  /** Entries that are not a bare http(s) origin (reported, never trusted). */
  invalid: string[]
}

/** Parse a comma-separated origin list (CORS_ORIGIN) into exact origins. */
export function parseOriginList(raw: string | undefined): ParsedOriginList {
  const origins: string[] = []
  const invalid: string[] = []
  for (const entry of (raw ?? "").split(",")) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const origin = normalizeOrigin(trimmed)
    if (!origin) {
      invalid.push(trimmed)
    } else if (!origins.includes(origin)) {
      origins.push(origin)
    }
  }
  return { origins, invalid }
}

function canonicalOriginsForEnv(env: NodeJS.ProcessEnv): readonly string[] {
  return env.NODE_ENV === "production"
    ? PRODUCTION_CANONICAL_ORIGINS
    : DEVELOPMENT_CANONICAL_ORIGINS
}

export function resolveTrustedOrigins(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const origins = parseOriginList(
    env.CORS_ORIGIN?.trim() || DEFAULT_TRUSTED_ORIGINS
  ).origins
  for (const origin of canonicalOriginsForEnv(env)) {
    if (!origins.includes(origin)) origins.push(origin)
  }
  return origins
}

/** Exact match of a request Origin against the trusted origin list. No wildcards. */
export function isTrustedOrigin(
  candidate: string | undefined | null,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const origin = normalizeOrigin(candidate)
  return origin !== undefined && resolveTrustedOrigins(env).includes(origin)
}

export function resolvePublicAppUrl(): string {
  const raw = process.env.PUBLIC_APP_URL?.trim() || DEFAULT_PUBLIC_APP_URL
  return raw.replace(/\/+$/, "")
}

export function resolveUseSecureCookies(): boolean {
  return resolvePublicAppUrl().startsWith("https://")
}

export function resolveSessionSecret(): string {
  const secret =
    process.env.SESSION_SECRET?.trim() || process.env.BETTER_AUTH_SECRET?.trim()
  if (!secret || secret.length < 32) {
    throw new Error(
      "SESSION_SECRET must be set (≥32 random chars). Generate with: openssl rand -base64 48"
    )
  }
  return secret
}

/** Absent Origin is allowed here; the CSRF guard still protects the route. */
export function assertTrustedOrigin(originHeader: string | undefined): void {
  if (!originHeader?.trim()) return
  if (!isTrustedOrigin(originHeader)) {
    throw new Error("Untrusted origin")
  }
}
