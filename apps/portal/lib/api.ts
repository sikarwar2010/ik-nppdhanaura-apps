import { ApiError, createApiClient } from "@workspace/api-client"

function readBrowserCsrf(): string | null {
  if (typeof document === "undefined") return null
  const prefix = "csrf_token="
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim()
    if (!trimmed.startsWith(prefix)) continue
    const value = trimmed.slice(prefix.length)
    if (value.trim()) return decodeURIComponent(value.trim())
  }
  return null
}

let csrfRequest: Promise<string | null> | null = null

/**
 * Shares one in-flight request, but never keeps its result: the cookie is the
 * record. Keeping a failed or expired result made every later login and payment
 * on the page fail with "CSRF token missing or invalid" until a reload.
 */
function requestCsrfToken(): Promise<string | null> {
  csrfRequest ??= fetch("/api/v1/csrf", {
    credentials: "include",
    cache: "no-store",
  })
    .then((r) => (r.ok ? r.json() : null))
    .then(
      (json: { data?: { token?: string } } | null) =>
        json?.data?.token ?? readBrowserCsrf()
    )
    .catch(() => null)
    .finally(() => {
      csrfRequest = null
    })
  return csrfRequest
}

async function ensureCsrfToken(): Promise<string | null> {
  return readBrowserCsrf() ?? (await requestCsrfToken())
}

const SESSION_ENDED_CODES = new Set([
  "AUTH_SESSION_MISSING",
  "AUTH_SESSION_INVALID",
])

let leavingForLogin = false

/** Sends the user to sign in again, and back to the same page afterwards. */
function goToLoginAfterSessionEnd() {
  if (leavingForLogin || typeof window === "undefined") return
  const { pathname, search } = window.location
  if (pathname === "/login" || pathname === "/reset-password") return
  leavingForLogin = true
  const next = encodeURIComponent(`${pathname}${search}`)
  window.location.assign(`/login?expired=1&next=${next}`)
}

/**
 * The CSRF check runs before any handler, so a refused request changed nothing
 * and is safe to send once more with a fresh token.
 */
async function repairRequest(error: ApiError): Promise<boolean> {
  if (error.code === "CSRF_VALIDATION_FAILED") {
    return Boolean(await requestCsrfToken())
  }
  if (error.status === 401 && SESSION_ENDED_CODES.has(error.code)) {
    goToLoginAfterSessionEnd()
  }
  return false
}

/**
 * Same-origin only. Session cookies are first-party on the portal host
 * (localhost / portal.nppdhanaura.in) and forwarded by proxyToApi.
 * Do not point this at Nest — that would drop cookies on cross-origin fetches.
 */
export const api = createApiClient({
  baseUrl: "",
  getHeaders: async (): Promise<Record<string, string>> => {
    const token = await ensureCsrfToken()
    return token ? { "X-CSRF-Token": token } : {}
  },
  onError: repairRequest,
})

export { ApiError }

export type MeUser = {
  id: string
  email: string
  name: string
  phone?: string | null
  status: string
  permissions: string[]
  roles: string[]
}

export type AuthSessionItem = {
  id: string
  createdAt: string
  lastActiveAt: string
  expiresAt: string
  ipAddress: string | null
  userAgent: string | null
  current: boolean
}
