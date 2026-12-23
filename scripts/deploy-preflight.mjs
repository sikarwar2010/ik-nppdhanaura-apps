#!/usr/bin/env node
/**
 * NPP Dhanaura deployment preflight. Never prints secret values.
 *
 *   node scripts/deploy-preflight.mjs --env-file .env.hostinger
 *   node scripts/deploy-preflight.mjs --target dokploy --env-file .env
 *   node scripts/deploy-preflight.mjs --env-file .env.hostinger.example --allow-placeholders   # CI
 *
 * Options
 *   --target hostinger|dokploy   compose file + rules (default hostinger)
 *   --env-file <path>            env file to check (default .env.hostinger, else .env)
 *   --allow-placeholders         CHANGE_ME / example values are warnings (CI only)
 *   --skip-docker                do not run `docker compose config`
 *   --skip-dns                   do not check that the public hosts resolve
 *
 * Exit code 1 when any check fails.
 */
import { spawnSync } from "node:child_process"
import { lookup } from "node:dns/promises"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const target = opt("--target", "hostinger")
if (!["hostinger", "dokploy"].includes(target)) {
  console.error(`Unknown --target ${target} (use hostinger or dokploy)`)
  process.exit(2)
}
const composeFile =
  target === "hostinger" ? "docker-compose.hostinger.yml" : "docker-compose.prod.yml"
const defaultEnv =
  target === "hostinger" && existsSync(join(root, ".env.hostinger")) ? ".env.hostinger" : ".env"
const envFile = resolve(process.cwd(), opt("--env-file", defaultEnv))
const allowPlaceholders = flag("--allow-placeholders")

let failures = 0
let warnings = 0
const ok = (m) => console.log(`  ok    ${m}`)
const fail = (m) => {
  failures++
  console.log(`  FAIL  ${m}`)
}
const warn = (m) => {
  warnings++
  console.log(`  warn  ${m}`)
}
const softFail = (m) => (allowPlaceholders ? warn(m) : fail(m))

/** Minimal dotenv parser matching Compose: KEY=value, optional quotes, # comments. */
function parseEnv(text) {
  const out = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!m) continue
    let v = m[2]
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    } else {
      v = v.replace(/\s+#.*$/, "").trim()
    }
    out[m[1]] = v
  }
  return out
}

/** Values committed in example files must never be used as production secrets. */
function committedExampleValues() {
  const values = new Set()
  for (const f of [".env.example", ".env.production.example", ".env.dokploy.example", "apps/api/.env.example", "apps/portal/.env.example", "apps/web/.env.example"]) {
    const p = join(root, f)
    if (!existsSync(p)) continue
    // Include commented-out sample lines too (`# KEY=value`).
    const env = parseEnv(readFileSync(p, "utf8").replace(/^#\s*(?=[A-Z_]+=)/gm, ""))
    for (const [k, v] of Object.entries(env)) {
      if (/PASSWORD|SECRET|KEY/.test(k) && v.length >= 6) values.add(v)
    }
  }
  // Local docker-compose.yml defaults, e.g. ${SEED_ADMIN_PASSWORD:-value}
  const local = join(root, "docker-compose.yml")
  if (existsSync(local)) {
    for (const m of readFileSync(local, "utf8").matchAll(/\$\{[A-Z_]*(?:PASSWORD|SECRET)[A-Z_]*:-([^}]+)\}/g)) {
      values.add(m[1])
    }
  }
  return values
}

console.log(`\nNPP Dhanaura preflight  target=${target}  compose=${composeFile}`)
console.log(`env file: ${envFile}\n`)

// ------------------------------------------------------------------ files
console.log("Files")
// Hostinger pulls prebuilt images (no build); Dokploy builds from source.
const requiredFiles =
  target === "hostinger"
    ? [composeFile]
    : [
        composeFile,
        "docker/api.Dockerfile",
        "docker/portal.Dockerfile",
        "docker/web.Dockerfile",
        "docker/api-entrypoint.sh",
        "pnpm-lock.yaml",
        "apps/portal/app/fonts/eb-garamond/EBGaramond-Variable.woff2",
        "apps/portal/app/fonts/lato/Lato-Regular.woff2",
        "apps/portal/app/fonts/geist/Geist-Variable.woff2",
        "apps/portal/app/fonts/noto-sans-devanagari/NotoSansDevanagari-Variable.woff2",
        "apps/web/app/fonts/inter/Inter-Variable.woff2",
        "apps/web/app/fonts/noto-sans-devanagari/NotoSansDevanagari-Variable.woff2",
      ]
for (const f of requiredFiles) {
  existsSync(join(root, f)) ? ok(f) : fail(`${f} is missing`)
}
const entry = join(root, "docker/api-entrypoint.sh")
if (existsSync(entry) && readFileSync(entry, "utf8").includes("\r\n")) {
  fail("docker/api-entrypoint.sh has CRLF line endings (container will fail to exec it)")
}

// ------------------------------------------------------------------ env
console.log("\nEnvironment")
if (!existsSync(envFile)) {
  fail(`env file not found: ${envFile}`)
  finish()
}
const env = parseEnv(readFileSync(envFile, "utf8"))
const has = (k) => typeof env[k] === "string" && env[k].trim() !== ""

const required = [
  "PUBLIC_WEB_URL",
  "PUBLIC_PORTAL_URL",
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
  "POSTGRES_DB",
  "REDIS_PASSWORD",
  "SESSION_SECRET",
  "SEED_ADMIN_EMAIL",
  "SEED_ADMIN_PASSWORD",
  ...(target === "hostinger" ? ["ACME_EMAIL"] : []),
]
const seedAliases = { SEED_ADMIN_EMAIL: "SUPER_ADMIN_EMAIL", SEED_ADMIN_PASSWORD: "SUPER_ADMIN_PASSWORD" }
for (const k of required) {
  if (has(k)) ok(`${k} is set`)
  else if (target === "dokploy" && seedAliases[k] && has(seedAliases[k])) ok(`${seedAliases[k]} is set`)
  else fail(`${k} is missing or empty`)
}

const placeholder = /CHANGE_ME|changeme|example\.(com|org|invalid)|your[-_]?(password|secret)/i
const leaked = committedExampleValues()
for (const [k, v] of Object.entries(env)) {
  if (!v) continue
  if (placeholder.test(v)) softFail(`${k} still contains a placeholder value`)
  else if (/PASSWORD|SECRET|_KEY$/.test(k) && leaked.has(v)) {
    softFail(`${k} equals a value committed in an example file - use a new secret`)
  }
}

const publicHosts = []
for (const k of ["PUBLIC_WEB_URL", "PUBLIC_PORTAL_URL"]) {
  if (!has(k)) continue
  try {
    const u = new URL(env[k])
    if (u.protocol !== "https:") fail(`${k} must use https://`)
    else if (env[k].endsWith("/") || (u.pathname && u.pathname !== "/") || u.search || u.hash) fail(`${k} must be an origin without path or trailing slash`)
    else if (u.origin !== env[k]) fail(`${k} must be written in canonical form: ${u.origin}`)
    else {
      ok(`${k} is an https origin (${u.origin})`)
      publicHosts.push([k, u.hostname])
    }
  } catch {
    fail(`${k} is not a valid URL`)
  }
}
// The API trusts exactly these origins. A host that does not resolve (e.g. a
// one-letter typo) means every staff login fails with "Request origin is not
// allowed", because browsers reach the portal under a different name.
if (flag("--skip-dns")) {
  warn("DNS check skipped (--skip-dns)")
} else {
  for (const [k, host] of publicHosts) {
    try {
      const { address } = await lookup(host)
      ok(`${k} host ${host} resolves (${address})`)
    } catch (err) {
      softFail(`${k} host ${host} does not resolve (${err.code ?? err.message}) - must match the Dokploy domain and DNS record exactly`)
    }
  }
}
if (has("PUBLIC_WEB_URL") && env.PUBLIC_WEB_URL === env.PUBLIC_PORTAL_URL) {
  fail("PUBLIC_WEB_URL and PUBLIC_PORTAL_URL must be different hosts")
}

if (has("SESSION_SECRET") && env.SESSION_SECRET.length < 32) fail("SESSION_SECRET must be at least 32 characters")
if (has("SEED_ADMIN_PASSWORD") && env.SEED_ADMIN_PASSWORD.length < 12) {
  warn("SEED_ADMIN_PASSWORD is shorter than 12 characters (API minimum is 8)")
}
for (const k of ["POSTGRES_PASSWORD", "REDIS_PASSWORD"]) {
  if (!has(k)) continue
  if (env[k].length < 16) warn(`${k} is shorter than 16 characters`)
  // @ : / # ? % are safe: docker/api-entrypoint.sh percent-encodes them.
  if (/\s/.test(env[k])) fail(`${k} contains whitespace - pick another character`)
  if (/["'\\]/.test(env[k])) warn(`${k} contains quotes or backslashes - Compose may strip or unescape them`)
  if (env[k].includes("$")) fail(`${k} contains '$' - Compose expands it inside env files; pick another character`)
  if (/%[0-9A-Fa-f]{2}/.test(env[k])) {
    warn(`${k} looks percent-encoded - store the raw password; the API entrypoint encodes DATABASE_URL / REDIS_URL once`)
  }
}
for (const k of ["DATABASE_URL", "REDIS_URL", "CORS_ORIGIN", "PUBLIC_APP_URL", "API_INTERNAL_URL"]) {
  if (has(k)) warn(`${k} is derived by compose - remove it from the env file`)
}
if (/^(1|true|yes|on)$/i.test((env.SEED_ADMIN_RESET_PASSWORD ?? "").trim())) {
  warn("SEED_ADMIN_RESET_PASSWORD is on - the Super Admin password is reset on every API restart; remove it after one deploy")
}
// Online payments.
const provider = (env.PAYMENT_PROVIDER ?? "").trim().toLowerCase()
if (target === "hostinger") {
  // docker-compose.hostinger.yml fixes PAYMENT_PROVIDER=disabled and maps no
  // ATOM_* key, so such values in the env file have no effect.
  const ignored = Object.keys(env).filter((k) => k === "PAYMENT_PROVIDER" || k.startsWith("ATOM_"))
  if (ignored.length) warn(`${ignored.join(", ")} ignored - online payments are fixed to disabled in docker-compose.hostinger.yml`)
  ok("Online payments: disabled - offline collection only (no NTT Atom credentials needed)")
} else if (provider === "sandbox") {
  fail("PAYMENT_PROVIDER=sandbox is rejected by the API in production")
} else if (provider === "atom") {
  // Mirrors apps/api/src/payments/payment-gateway-config.ts: incomplete
  // credentials keep the gateway disabled (startup is never blocked).
  const atomRequired = ["ATOM_BASE_URL", "ATOM_MERCH_ID", "ATOM_PASSWORD", "ATOM_API_SECRET_KEY", "ATOM_AES_REQUEST_KEY", "ATOM_RESP_HASH_KEY", "ATOM_RETURN_URL", "ATOM_CALLBACK_URL"]
  const atomMissing = atomRequired.filter((k) => !has(k))
  if (atomMissing.length) fail(`PAYMENT_PROVIDER=atom but missing: ${atomMissing.join(", ")} (gateway would stay disabled)`)
  else ok("Online payments: NTT Atom configured")
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith("ATOM_") && v.trim() === "") fail(`${k} is present but blank - comment it out so the API fallback applies`)
  }
} else {
  ok(`Online payments: disabled${provider ? ` (PAYMENT_PROVIDER=${provider})` : ""} - offline collection only`)
}
if (target === "hostinger") {
  // Required by docker-compose.hostinger.yml; must be an immutable release tag.
  const tag = (env.IMAGE_TAG ?? "").trim()
  if (!tag) fail("IMAGE_TAG is missing - use the sha-xxxxxxx tag published by the Release images workflow")
  else if (placeholder.test(tag)) { /* reported by the placeholder check above */ }
  else if (/^(sha-[0-9a-f]{7,40}|v\d+\.\d+\.\d+)$/.test(tag)) ok(`IMAGE_TAG ${tag} is an immutable release tag`)
  else fail(`IMAGE_TAG '${tag}' is not an immutable release tag (expected sha-xxxxxxx or vX.Y.Z; 'latest' is not allowed)`)
}

// ------------------------------------------------------------------ compose
console.log("\nDocker Compose")
if (flag("--skip-docker")) {
  warn("docker compose config skipped (--skip-docker)")
} else {
  const v = spawnSync("docker", ["compose", "version", "--short"], { encoding: "utf8" })
  if (v.status !== 0) {
    warn("docker compose not available - skipped config validation")
  } else {
    const [maj] = v.stdout.trim().replace(/^v/, "").split(".").map(Number)
    // The compose files use the Compose v2 spec (`${VAR:?}`, healthcheck
    // conditions, network aliases); no newer syntax is required.
    if (maj < 2) fail(`Docker Compose ${v.stdout.trim()} is too old (need Compose v2)`)
    else ok(`Docker Compose ${v.stdout.trim()}`)
    const r = spawnSync(
      "docker",
      ["compose", "--env-file", envFile, "-f", join(root, composeFile), "config", "--quiet"],
      { cwd: root, encoding: "utf8" }
    )
    // Compose errors name variables, never their values.
    if (r.status === 0) ok(`${composeFile} is valid with this env file`)
    else fail(`docker compose config failed:\n        ${(r.stderr || r.stdout).trim().split("\n").join("\n        ")}`)
  }
}

finish()

function finish() {
  console.log(`\n${failures ? "FAILED" : "PASSED"}: ${failures} failure(s), ${warnings} warning(s)\n`)
  process.exit(failures ? 1 : 0)
}
