import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const fontsRoot = join(webRoot, "app/fonts")

describe("website self-hosted fonts", () => {
  it("does not import next/font/google", () => {
    for (const file of [
      join(webRoot, "app/layout.tsx"),
      join(fontsRoot, "index.ts"),
    ]) {
      const src = readFileSync(file, "utf8")
      assert.doesNotMatch(src, /from ["']next\/font\/google["']/)
      assert.doesNotMatch(src, /fonts\.googleapis\.com/)
    }
    assert.match(readFileSync(join(fontsRoot, "index.ts"), "utf8"), /next\/font\/local/)
  })

  it("ships licensed Inter and Noto Sans Devanagari WOFF2 files", () => {
    for (const rel of [
      "inter/Inter-Variable.woff2",
      "noto-sans-devanagari/NotoSansDevanagari-Variable.woff2",
    ]) {
      const path = join(fontsRoot, rel)
      assert.equal(existsSync(path), true, rel)
      const buf = readFileSync(path)
      assert.equal(buf.subarray(0, 4).toString("ascii"), "wOF2", rel)
    }
    for (const family of ["inter", "noto-sans-devanagari"]) {
      assert.match(
        readFileSync(join(fontsRoot, family, "OFL.txt"), "utf8"),
        /SIL OPEN FONT LICENSE/
      )
    }
  })
})
