import { normalizeOrigin, parseOriginList } from "../auth/session-options"
import { describeRedisEndpoint } from "../common/redis.client"
import { resolveSeedAdminConfig } from "../db/seed-admin-config"

export type ValidateEnvOptions = {
  /** Validate Super Admin seed credentials (container startup / seed-cli). */
  includeSeedAdmin?: boolean
  env?: NodeJS.ProcessEnv
}

function isProduction(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === "production"
}

const RESERVED_CHARS_HINT =
  "percent-encode reserved characters (@ : / # ? %) in the user/password, or let docker/api-entrypoint.sh build it from POSTGRES_* / REDIS_PASSWORD"

/**
 * Structural check of a connection URL. Unencoded reserved characters in a
 * password shift the host/port/database or turn the tail into a fragment.
 * Never includes the value in the message.
 */
export function connectionUrlError(
  name: string,
  value: string,
  protocols: string[]
): string | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return `${name} is malformed (${RESERVED_CHARS_HINT})`
  }
  if (!protocols.includes(url.protocol)) {
    return `${name} is malformed (expected ${protocols.map((p) => `${p}//`).join(" or ")})`
  }
  if (!url.hostname || url.hash) {
    return `${name} is malformed (${RESERVED_CHARS_HINT})`
  }
  return undefined
}

function collectOriginErrors(
  env: NodeJS.ProcessEnv,
  production: boolean
): string[] {
  const errors: string[] = []
  const rawCors = env.CORS_ORIGIN?.trim()

  if (!rawCors) {
    if (production) {
      errors.push(
        "CORS_ORIGIN is required in production (compose derives it from PUBLIC_PORTAL_URL and PUBLIC_WEB_URL)"
      )
    }
  } else {
    const { origins, invalid } = parseOriginList(rawCors)
    if (invalid.length > 0) {
      errors.push(
        `CORS_ORIGIN entries must be exact origins like https://portal.example.in (no path, no trailing text, no wildcard); invalid: ${invalid.join(", ")}`
      )
    }
    if (production) {
      const insecure = origins.filter((o) => !o.startsWith("https://"))
      if (insecure.length > 0) {
        errors.push(
          `CORS_ORIGIN must use https:// in production; got: ${insecure.join(", ")}`
        )
      }
    }
  }

  const trusted = parseOriginList(rawCors).origins
  const rawAppUrl = env.PUBLIC_APP_URL?.trim()
  if (!rawAppUrl) {
    if (production) {
      errors.push(
        "PUBLIC_APP_URL is required in production (set PUBLIC_PORTAL_URL in Dokploy; compose maps it to PUBLIC_APP_URL)"
      )
    }
  } else {
    const appOrigin = normalizeOrigin(rawAppUrl)
    if (!appOrigin) {
      errors.push(
        "PUBLIC_APP_URL must be the staff portal origin, e.g. https://portal.example.in (no path)"
      )
    } else {
      if (production && !appOrigin.startsWith("https://")) {
        errors.push("PUBLIC_APP_URL must use https:// in production")
      }
      // Staff login posts from the portal origin; if it is not trusted,
      // every login fails with INVALID_ORIGIN.
      if (production && rawCors && !trusted.includes(appOrigin)) {
        errors.push(
          `CORS_ORIGIN must include the staff portal origin PUBLIC_APP_URL (${appOrigin})`
        )
      }
    }
  }

  const rawWebUrl = env.PUBLIC_WEB_URL?.trim()
  if (rawWebUrl) {
    const webOrigin = normalizeOrigin(rawWebUrl)
    if (!webOrigin) {
      errors.push(
        "PUBLIC_WEB_URL must be the citizen website origin, e.g. https://example.in (no path)"
      )
    } else if (production && rawCors && !trusted.includes(webOrigin)) {
      errors.push(
        `CORS_ORIGIN must include the citizen website origin PUBLIC_WEB_URL (${webOrigin})`
      )
    }
  }

  if (production) {
    const oneP = /(?:^|[/.])portal\.npdhanaura\.in(?:[:/]|$)/i
    for (const [name, value] of [
      ["PUBLIC_APP_URL", rawAppUrl],
      ["PUBLIC_WEB_URL", rawWebUrl],
      ["CORS_ORIGIN", rawCors],
    ] as const) {
      if (value && oneP.test(value)) {
        errors.push(
          `${name} uses portal.npdhanaura.in (one p). The live staff portal is https://portal.nppdhanaura.in`
        )
      }
    }
  }

  return errors
}

function parseBodyLimitMb(raw: string | undefined): number | undefined {
  const value = raw?.trim().toLowerCase()
  if (!value) return undefined
  const match = value.match(/^(\d+(?:\.\d+)?)(b|kb|mb|gb)?$/)
  if (!match) return undefined
  const amount = Number(match[1])
  const unit = match[2] ?? "b"
  if (unit === "gb") return amount * 1024
  if (unit === "mb") return amount
  if (unit === "kb") return amount / 1024
  return amount / (1024 * 1024)
}

/**
 * Excel / attachment uploads are multipart and use IMPORT_MAX_FILE_SIZE_MB.
 * REQUEST_BODY_LIMIT applies only to JSON / urlencoded bodies. Warn via error
 * only when the JSON limit is missing or unreadable; do not force JSON to 50mb.
 */
function collectUploadLimitErrors(env: NodeJS.ProcessEnv): string[] {
  const errors: string[] = []
  const importMb = Number(env.IMPORT_MAX_FILE_SIZE_MB ?? 50)
  if (!Number.isFinite(importMb) || importMb <= 0) {
    errors.push("IMPORT_MAX_FILE_SIZE_MB must be a positive number")
  }
  const bodyLimit = env.REQUEST_BODY_LIMIT?.trim()
  if (bodyLimit && parseBodyLimitMb(bodyLimit) === undefined) {
    errors.push(
      "REQUEST_BODY_LIMIT must look like 25mb (JSON/urlencoded only; multipart uploads use IMPORT_MAX_FILE_SIZE_MB)"
    )
  }
  return errors
}

function collectProductionErrors(env: NodeJS.ProcessEnv): string[] {
  const errors: string[] = []

  const sessionSecret = env.SESSION_SECRET?.trim()
  if (!sessionSecret || sessionSecret.length < 32) {
    errors.push(
      "SESSION_SECRET must be set (≥32 random chars). Generate with: openssl rand -base64 48"
    )
  }

  if (!env.STORAGE_DIR?.trim()) {
    errors.push(
      "STORAGE_DIR is required in production (compose sets /app/uploads)"
    )
  }

  const paymentProvider = env.PAYMENT_PROVIDER?.trim().toLowerCase()
  if (paymentProvider === "sandbox") {
    errors.push(
      "PAYMENT_PROVIDER must not be sandbox in production (remove it or set PAYMENT_PROVIDER=disabled; use atom only with live credentials)"
    )
  }

  return errors
}

/**
 * Fail fast with a clear, multi-line message when required env vars are missing.
 * Called before migrations/seed in Docker and again when Nest boots.
 */
export function assertRequiredEnv(options: ValidateEnvOptions = {}): void {
  const env = options.env ?? process.env
  const errors: string[] = []

  const databaseUrl = env.DATABASE_URL?.trim()
  if (!databaseUrl) {
    errors.push(
      "DATABASE_URL is required (the API entrypoint derives it from POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB)"
    )
  } else {
    const error = connectionUrlError("DATABASE_URL", databaseUrl, [
      "postgresql:",
      "postgres:",
    ])
    if (error) errors.push(error)
  }

  const redisUrl = env.REDIS_URL?.trim()
  if (!redisUrl) {
    errors.push(
      "REDIS_URL is required (local: redis://127.0.0.1:6380; production: the API entrypoint derives it from REDIS_PASSWORD)"
    )
  } else {
    const error = connectionUrlError("REDIS_URL", redisUrl, [
      "redis:",
      "rediss:",
    ])
    if (error) {
      errors.push(error)
    } else {
      try {
        describeRedisEndpoint(redisUrl)
      } catch (err) {
        errors.push(
          err instanceof Error ? err.message : "REDIS_URL is malformed"
        )
      }
    }
  }

  if (!env.SESSION_SECRET?.trim() && !env.BETTER_AUTH_SECRET?.trim()) {
    errors.push(
      "SESSION_SECRET is required (≥32 chars). Copy from apps/api/.env.example"
    )
  } else if (
    env.SESSION_SECRET?.trim() &&
    env.SESSION_SECRET.trim().length < 32
  ) {
    errors.push("SESSION_SECRET must be at least 32 characters")
  }

  if (isProduction(env)) {
    errors.push(...collectProductionErrors(env))
    errors.push(...collectUploadLimitErrors(env))
  }
  errors.push(...collectOriginErrors(env, isProduction(env)))

  if (options.includeSeedAdmin) {
    try {
      resolveSeedAdminConfig(env)
    } catch (error) {
      errors.push(
        error instanceof Error
          ? error.message
          : "Invalid Super Admin seed config"
      )
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Environment validation failed:\n${errors.map((line) => `  - ${line}`).join("\n")}`
    )
  }
}
