import { Injectable, Logger, NestMiddleware } from "@nestjs/common"
import type { NextFunction, Request, Response } from "express"

import { isTrustedOrigin, resolveTrustedOrigins } from "../auth/session-options"
import { isMutatingMethod } from "./csrf"

const logger = new Logger("OriginValidation")

// Bounded so a flood of forged Origin headers cannot flood the log.
const MAX_LOGGED_REJECTIONS = 50
const loggedRejections = new Set<string>()

function headerValue(value: string | string[] | undefined): string {
  const first = Array.isArray(value) ? value[0] : value
  return (first ?? "").split(",")[0]?.trim().slice(0, 200) ?? ""
}

/**
 * One warning per distinct rejected origin: names the origin, the forwarded
 * host and the trusted list (all public values) so a PUBLIC_PORTAL_URL /
 * PUBLIC_WEB_URL mismatch is visible in `docker logs` without guessing.
 */
function logRejectedOrigin(candidate: string, req: Request): void {
  const key = candidate.slice(0, 200)
  if (loggedRejections.has(key) || loggedRejections.size >= MAX_LOGGED_REJECTIONS) {
    return
  }
  loggedRejections.add(key)
  logger.warn(
    `Rejected ${req.method} ${req.path}: origin "${key}" ` +
      `(x-forwarded-host "${headerValue(req.headers["x-forwarded-host"])}") ` +
      `is not in CORS_ORIGIN [${resolveTrustedOrigins().join(", ")}]. ` +
      `If this is the real portal/web address, fix PUBLIC_PORTAL_URL / PUBLIC_WEB_URL and redeploy.`
  )
}

const JSON_CONTENT_TYPES = new Set([
  "application/json",
  "application/json; charset=utf-8",
])

export function isAtomGatewayPath(path: string | undefined): boolean {
  return Boolean(path?.includes("/payments/gateway/"))
}

@Injectable()
export class OriginValidationMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    if (!isMutatingMethod(req.method)) {
      next()
      return
    }

    if (isAtomGatewayPath(req.originalUrl) || isAtomGatewayPath(req.path)) {
      next()
      return
    }

    const contentType = req.headers["content-type"]?.split(";")[0]?.trim()
    if (
      contentType &&
      !JSON_CONTENT_TYPES.has(contentType) &&
      !contentType.startsWith("multipart/form-data")
    ) {
      res.status(415).json({
        success: false,
        error: {
          code: "UNSUPPORTED_MEDIA_TYPE",
          message: "Unsupported Content-Type",
        },
      })
      return
    }

    const originHeader = req.headers.origin?.trim()
    const refererHeader = req.headers.referer?.trim()

    const originFromReferer = refererHeader
      ? (() => {
          try {
            const url = new URL(refererHeader)
            return `${url.protocol}//${url.host}`
          } catch {
            return undefined
          }
        })()
      : undefined

    const candidate = originHeader || originFromReferer
    if (candidate && !isTrustedOrigin(candidate)) {
      logRejectedOrigin(candidate, req)
      res.status(403).json({
        success: false,
        error: {
          code: "INVALID_ORIGIN",
          message: "Request origin is not allowed",
        },
      })
      return
    }

    next()
  }
}
