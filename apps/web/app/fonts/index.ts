import localFont from "next/font/local"

/** Self-hosted Inter (latin). Replaces next/font/google for Docker/Turbopack builds. */
export const inter = localFont({
  src: "./inter/Inter-Variable.woff2",
  variable: "--font-inter-sans",
  display: "swap",
  weight: "100 900",
})

/** Devanagari + basic Latin for Hindi pages. */
export const notoDeva = localFont({
  src: "./noto-sans-devanagari/NotoSansDevanagari-Variable.woff2",
  variable: "--font-noto-deva",
  display: "swap",
  weight: "100 900",
})
