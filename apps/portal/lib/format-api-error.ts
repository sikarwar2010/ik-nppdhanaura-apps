import { ApiError } from "@workspace/api-client"

type ErrorLike = { code?: string; message?: string; status?: number }

const PLAIN: Record<string, string> = {
  API_UNAVAILABLE:
    "The portal server is not responding. Wait a minute and try again.",
  API_TIMEOUT: "The server took too long to answer. Try again.",
  AUTH_STORE_UNAVAILABLE:
    "The portal server is not ready yet. Wait a minute and try again.",
  FORBIDDEN: "Your account is not allowed to do this. Ask an administrator.",
  RATE_LIMITED: "Too many requests in a short time. Wait a minute and try again.",
}

/**
 * One sentence for staff. Request paths and status codes stay in the server
 * log; here they only hid the message. An unexpected failure keeps its code, so
 * it can be read out to the administrator.
 */
export function formatApiError(
  error: unknown,
  fallback = "Something went wrong. Try again."
): string {
  if (error instanceof TypeError) return PLAIN.API_UNAVAILABLE!
  if (!error || typeof error !== "object") return fallback
  const { code, message, status } = error as ErrorLike
  if (code && PLAIN[code]) return PLAIN[code]
  const text = stripRequestDetails(message ?? "")
  if (status !== undefined && status >= 500) {
    return `${fallback}${code ? ` (${code})` : ""}`
  }
  return text || fallback
}

function stripRequestDetails(message: string): string {
  return message.replace(/\s*\[\d{3} [A-Z]+ [^\]]+\]\s*$/, "").trim()
}

export { ApiError }
