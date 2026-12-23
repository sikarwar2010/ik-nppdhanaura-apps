# Portal fonts (self-hosted)

These WOFF2 files are committed so `next build` never contacts Google Fonts.

| Family | Files | CSS variable | Used by |
| --- | --- | --- | --- |
| Geist | `geist/Geist-Variable.woff2` | `--font-sans` | root layout |
| Geist Mono | `geist-mono/GeistMono-Variable.woff2` | `--font-mono` | root layout |
| Noto Sans Devanagari | `noto-sans-devanagari/NotoSansDevanagari-Variable.woff2` | `--font-deva` | Hindi UI |
| EB Garamond | `eb-garamond/EBGaramond-Variable.woff2` | `--font-auth-display` | login |
| Lato | `lato/Lato-Light.woff2`, `Lato-Regular.woff2`, `Lato-Bold.woff2` | `--font-auth-body` | login |

Each family directory includes the SIL Open Font License (`OFL.txt`).
