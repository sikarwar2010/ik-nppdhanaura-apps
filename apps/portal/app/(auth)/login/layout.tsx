import { cn } from "@workspace/ui/lib/utils"

import { authBody, authDisplay } from "../../fonts"

export default function LoginLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        authDisplay.variable,
        authBody.variable,
        "min-h-svh font-[family-name:var(--font-auth-body)]"
      )}
    >
      {children}
    </div>
  )
}
