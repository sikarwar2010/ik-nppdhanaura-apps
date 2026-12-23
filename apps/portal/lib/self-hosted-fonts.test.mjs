import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const portalRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const fontsRoot = join(portalRoot, "app/fonts")

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...walk(path))
    else out.push(path)
  }
  return out
}

describe("portal self-hosted fonts", () => {
  it("does not import next/font/google", () => {
    const files = [
      join(portalRoot, "app/layout.tsx"),
      join(portalRoot, "app/(auth)/login/layout.tsx"),
      join(fontsRoot, "index.ts"),
    ]
    for (const file of files) {
      const src = readFileSync(file, "utf8")
      assert.doesNotMatch(src, /from ["']next\/font\/google["']/)
      assert.doesNotMatch(src, /fonts\.googleapis\.com/)
      assert.doesNotMatch(src, /fonts\.gstatic\.com/)
    }
    assert.match(readFileSync(join(fontsRoot, "index.ts"), "utf8"), /next\/font\/local/)
  })

  it("ships licensed WOFF2 files with Devanagari coverage for Hindi UI", () => {
    const required = [
      "geist/Geist-Variable.woff2",
      "geist-mono/GeistMono-Variable.woff2",
      "noto-sans-devanagari/NotoSansDevanagari-Variable.woff2",
      "eb-garamond/EBGaramond-Variable.woff2",
      "lato/Lato-Light.woff2",
      "lato/Lato-Regular.woff2",
      "lato/Lato-Bold.woff2",
    ]
    for (const rel of required) {
      const path = join(fontsRoot, rel)
      assert.equal(existsSync(path), true, rel)
      const buf = readFileSync(path)
      assert.equal(buf.subarray(0, 4).toString("ascii"), "wOF2", rel)
      assert.ok(buf.length > 10_000, rel)
    }
    for (const family of [
      "geist",
      "geist-mono",
      "noto-sans-devanagari",
      "eb-garamond",
      "lato",
    ]) {
      const license = readFileSync(join(fontsRoot, family, "OFL.txt"), "utf8")
      assert.match(license, /SIL OPEN FONT LICENSE/)
    }
    const files = walk(fontsRoot)
    assert.ok(files.some((f) => f.endsWith(".woff2")))
  })
})
