/**
 * Where to go after signing in. Only a path inside this portal is accepted, so
 * a crafted login link cannot send staff to another site.
 */
export function safeNextPath(
  raw: string | null | undefined,
  fallback = "/dashboard"
): string {
  if (!raw || !raw.startsWith("/")) return fallback
  let url: URL
  try {
    url = new URL(raw, "http://portal.invalid")
  } catch {
    return fallback
  }
  if (url.origin !== "http://portal.invalid") return fallback
  if (/^\/(login|signup|api)(\/|$)/.test(url.pathname) || url.pathname === "/") {
    return fallback
  }
  return `${url.pathname}${url.search}`
}
