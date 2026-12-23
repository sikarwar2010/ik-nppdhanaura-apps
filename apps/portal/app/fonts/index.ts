import localFont from "next/font/local"

/** Self-hosted Geist (latin). Replaces next/font/google for Docker/Turbopack builds. */
export const geist = localFont({
  src: "./geist/Geist-Variable.woff2",
  variable: "--font-sans",
  display: "swap",
  weight: "100 900",
})

export const geistMono = localFont({
  src: "./geist-mono/GeistMono-Variable.woff2",
  variable: "--font-mono",
  display: "swap",
  weight: "100 900",
})

/** Devanagari + basic Latin so Hindi UI strings keep rendering. */
export const notoDevanagari = localFont({
  src: "./noto-sans-devanagari/NotoSansDevanagari-Variable.woff2",
  variable: "--font-deva",
  display: "swap",
  weight: "100 900",
})

export const authDisplay = localFont({
  src: "./eb-garamond/EBGaramond-Variable.woff2",
  variable: "--font-auth-display",
  display: "swap",
  weight: "400 800",
})

export const authBody = localFont({
  src: [
    { path: "./lato/Lato-Light.woff2", weight: "300", style: "normal" },
    { path: "./lato/Lato-Regular.woff2", weight: "400", style: "normal" },
    { path: "./lato/Lato-Bold.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-auth-body",
  display: "swap",
})
