import { describeHttpFailure } from "@workspace/types"

export type ApiClientOptions = {
  baseUrl?: string
  resolveBaseUrl?: () => string
  credentials?: RequestCredentials
  getHeaders?: () => HeadersInit | Promise<HeadersInit>
  /**
   * Called once per request when the server refuses it. Return true after
   * repairing the cause (for example a stale CSRF token) to send it again.
   * Only return true for refusals that happen before the request is handled.
   */
  onError?: (error: ApiError) => boolean | Promise<boolean>
}

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
    public requestId?: string,
    public path?: string,
    public details?: unknown
  ) {
    super(message)
    this.name = "ApiError"
  }
}

/** Alias used by citizen web (apps/web). */
export const PublicApiError = ApiError

function resolveRequestBaseUrl(options: ApiClientOptions): string {
  if (options.resolveBaseUrl) {
    return options.resolveBaseUrl().replace(/\/$/, "")
  }
  const configured = options.baseUrl?.trim()
  return configured ? configured.replace(/\/$/, "") : ""
}

function formatErrorMessage(
  status: number,
  json: { error?: { code?: string; message?: string } } | null,
  fallback: string,
  path: string,
  method = "GET"
): string {
  if (status === 429 && (json?.error?.code ?? "RATE_LIMITED") === "RATE_LIMITED") {
    return "Too many requests. Please wait a moment and try again."
  }
  // The server's own sentence is shown as it is. The path and status are on the
  // ApiError for logging; in front of staff they only hid the message.
  const fromServer = json?.error?.message?.trim()
  if (fromServer) return fromServer
  return describeHttpFailure({
    status,
    bodyMessage: json?.error?.message,
    statusText: fallback,
    method,
    path,
  })
}

export function createApiClient(options: ApiClientOptions) {
  const credentials = options.credentials ?? "include"

  async function send<T>(
    path: string,
    init: RequestInit,
    attempt = 0
  ): Promise<{ data: T; meta?: Record<string, unknown> }> {
    const headers = new Headers(init.headers)
    headers.set("Accept", "application/json")
    const extra = options.getHeaders ? await options.getHeaders() : undefined
    if (extra) {
      new Headers(extra).forEach((value, key) => headers.set(key, value))
    }

    const response = await fetch(`${resolveRequestBaseUrl(options)}${path}`, {
      ...init,
      headers,
      credentials,
      cache: "no-store",
    })

    const json = (await response.json().catch(() => null)) as {
      success?: boolean
      data?: T
      meta?: Record<string, unknown>
      error?: {
        code?: string
        message?: string
        requestId?: string
        details?: unknown
      }
    } | null

    if (!response.ok || json?.success === false) {
      const error = new ApiError(
        json?.error?.code ??
          (response.status === 404 ? "NOT_FOUND" : "REQUEST_FAILED"),
        formatErrorMessage(
          response.status,
          json,
          response.statusText,
          path,
          init.method ?? "GET"
        ),
        response.status,
        json?.error?.requestId,
        path,
        json?.error?.details
      )
      if (attempt === 0 && (await options.onError?.(error))) {
        return send<T>(path, init, 1)
      }
      throw error
    }

    return {
      data: (json?.data ?? json) as T,
      meta: json?.meta,
    }
  }

  function request<T>(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json")
    }
    return send<T>(path, { ...init, headers })
  }

  return {
    get: <T>(path: string) => request<T>(path),
    post: <T>(path: string, body?: unknown) =>
      request<T>(path, {
        method: "POST",
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    postForm: <T>(path: string, form: FormData) =>
      send<T>(path, { method: "POST", body: form }),
    patch: <T>(path: string, body?: unknown) =>
      request<T>(path, {
        method: "PATCH",
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    put: <T>(path: string, body?: unknown) =>
      request<T>(path, {
        method: "PUT",
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  }
}

export type ApiClient = ReturnType<typeof createApiClient>

export type PublicApiClientOptions = {
  resolveBaseUrl: () => string
}

/**
 * Citizen web client factory. The Next.js app must supply resolveBaseUrl
 * (browser: same-origin ""; server: API_INTERNAL_URL from app env).
 */
export function createPublicApiClient(options: PublicApiClientOptions) {
  return createApiClient({
    credentials: "omit",
    resolveBaseUrl: options.resolveBaseUrl,
  })
}
