import { knownSessionCookieNames } from "@workspace/types"
import { NextRequest, NextResponse } from "next/server"

const publicPaths = ["/login", "/signup", "/forgot-password", "/reset-password"]

function hasAuthSessionCookie(req: NextRequest) {
  const names = new Set(knownSessionCookieNames(process.env.SESSION_COOKIE_NAME))
  for (const name of names) {
    const token = req.cookies.get(name)?.value
    if (token?.trim()) return true
  }
  return false
}

export default async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl

  // Both are set when the server has already refused this session.
  const signedOut =
    req.nextUrl.searchParams.get("signedOut") === "1" ||
    req.nextUrl.searchParams.get("expired") === "1"
  const isPublic = publicPaths.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  )
  const hasSession = !signedOut && hasAuthSessionCookie(req)

  if (!isPublic && !hasSession && pathname !== "/") {
    const login = new URL("/login", req.url)
    login.searchParams.set("next", `${pathname}${req.nextUrl.search}`)
    return NextResponse.redirect(login)
  }

  // Password pages always open: a leftover cookie from an ended session used to
  // send the holder of a valid reset link back to the login page.
  if (hasSession && (pathname === "/login" || pathname === "/signup")) {
    return NextResponse.redirect(new URL("/dashboard", req.url))
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    /*
     * Pages only. Never run on /api/* — cloning request headers in the
     * Next.js proxy strips Cookie from Route Handlers, so Nest never
     * sees the session after login.
     */
    "/((?!_next/static|_next/image|favicon.ico|api/|.*\\..*).*)",
  ],
}
