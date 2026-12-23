# NPP Dhanaura — Dokploy production deployment

Stack (one Compose project, five services):

| Service    | Image                          | Port (internal only) | Public domain                                  |
| ---------- | ------------------------------ | -------------------- | ---------------------------------------------- |
| `postgres` | `postgres:16-alpine`           | 5432                 | none                                           |
| `redis`    | `redis:7-alpine`               | 6379                 | none                                           |
| `api`      | `nppdhanaura-api:<IMAGE_TAG>`  | 4000                 | none (reached via web `/api/*` and portal BFF) |
| `portal`   | `nppdhanaura-portal:<IMAGE_TAG>` | 3000               | `portal.nppdhanaura.in` (department portal)     |
| `web`      | `nppdhanaura-web:<IMAGE_TAG>`  | 3001                 | `nppdhanaura.in` (citizen site)               |

`api`, `portal` and `web` are **built on the Dokploy server from this repository** on every
deploy. Nothing is pulled from a registry for them.

---

## 0. Root cause of the Turbopack font build failure

```text
Next.js 16.3.4 (Turbopack)
Error: Turbopack build failed with 28 errors
Module not found: Can't resolve '@vercel/turbopack-next/internal/font/google/font'
next/font/google queries have exactly one entry
Import trace:
  [next]/internal/font/google/eb_garamond_eb013dbf.module.css
  ./apps/portal/app/(auth)/login/layout.tsx
Failed command: pnpm --filter portal build
```

`next/font/google` downloads CSS from Google at **build** time. Google sometimes answers
with extensionless `https://fonts.gstatic.com/l/font?kit=…&skey=…&v=…` URLs. Next.js 16.3.4
Turbopack parses those loader options as a query string, so the `&` characters split the
query (`vercel/next.js#99114`). The same sources also fail when the Docker build cannot
reach Google.

This repository now self-hosts the licensed WOFF2 files:

* Portal: `apps/portal/app/fonts/` (Geist, Geist Mono, Noto Sans Devanagari, EB Garamond, Lato)
* Website: `apps/web/app/fonts/` (Inter, Noto Sans Devanagari)

Each family directory includes `OFL.txt`. Builds no longer need Google Fonts network access.
Do not install `@vercel/turbopack-next` and do not downgrade Next.js for this failure.

If a future Turbopack regression remains after the local fonts are in place, reproduce with
`pnpm --filter portal exec next build --webpack` as a controlled fallback and keep the
Turbopack default unless that webpack build is the only one that succeeds.

---

## 1. Root cause of `No such image: ringerlabs-dhanaura-apps-api:latest`

```text
api Skipped No image to be pulled
portal Skipped No image to be pulled
web Skipped No image to be pulled
Error response from daemon: No such image: ringerlabs-dhanaura-apps-api:latest
```

* `Skipped – No image to be pulled` is **not** an error. Compose prints it in a **pull** step
  for services that have `build:` but no `image:`.
* The fatal line means Compose then **created containers** for the implicit image
  `<project>-<service>:latest` without building it.

Reproduced locally (Docker 29.10 / Compose 5.8) with a minimal project using the old
pattern (`build:` only, no `image:`):

| Command sequence | Result |
| --- | --- |
| `up -d --build --remove-orphans` (Dokploy Deploy) | builds, OK |
| image pruned, then `up -d --no-recreate` (Dokploy Start) | builds, OK |
| image absent, `up -d --build --pull always` (Dokploy "pull images") | builds, OK |
| `docker compose pull` then `up -d --no-build` | **`api Skipped No image to be pulled` → `No such image: repro-api:latest`** |

So the exact production log comes from a **pull step followed by a non-building `up`**. Dokploy's
built-in compose command (`compose -p <app> -f <path> up -d --build --remove-orphans`) never does
that. The likely source is a **custom Command** in Dokploy → Compose → General → Advanced
(it replaces Dokploy's command entirely), or an older Dokploy/Compose release on the server.
**Check that field and clear it.** The production Dokploy log/command could not be inspected from
the repository.

Contributing factors fixed in the repo:
* No `image:`, so the image name depended on the Dokploy app name and was easy to lose.
* Dokploy's Daily Docker Cleanup (`docker image prune --all --force`) deletes these images
  whenever no container uses them (Dokploy issue #3973), which turns any non-building command into
  this error.

### Fix in the repository

Each app service now has:

```yaml
image: nppdhanaura-api:${IMAGE_TAG:-latest}
pull_policy: build
build: { context: ., dockerfile: docker/api.Dockerfile }
```

`pull_policy: build` tells Compose to **build the image from source on every `up` and never
pull it**, so a plain `pull` + `up` (or `up` after the daily cleanup) still builds first. It
cannot override an explicit `--no-build`. That is why the custom Command must be cleared.
A BuildKit pnpm-store cache makes rebuilds of unchanged code fast.

Also in this compose file: required-variable checks (`${VAR:?}`), Redis password passed via the
container environment (not Compose word-splitting), log rotation, and `stop_grace_period`.
The API image now starts through `docker/api-entrypoint.sh` (same lifecycle: validate → P3009
self-heal → `migrate deploy` → seed → `exec` Nest). Compose passes `POSTGRES_*` /
`REDIS_PASSWORD` as separate parts with `DATABASE_URL: ""` / `REDIS_URL: ""`; the entrypoint
builds both URLs with every component percent-encoded, so reserved characters in passwords are
safe. Portal and web no longer load `.env` (`env_file`), so they never hold database, Redis,
session or admin secrets.

Validate before deploying: `node scripts/deploy-preflight.mjs --target dokploy --env-file .env`.
Hostinger uses a separate file: see [hostinger.md](hostinger.md).

---

## 2. Dokploy dashboard settings (must be set in the UI)

**Compose service → General**

| Setting      | Value                                                                    |
| ------------ | ------------------------------------------------------------------------ |
| Provider     | Git / GitHub (this repository), branch `main`                            |
| Compose Type | **Docker Compose** (not *Stack*: Swarm stacks cannot build images)       |
| Compose Path | `./docker-compose.prod.yml`                                              |
| Command      | **empty** (remove any custom command, especially one without `--build`)  |

**Advanced**

| Setting                       | Value                                                              |
| ----------------------------- | ------------------------------------------------------------------ |
| Isolated Deployments          | ON                                                                 |
| Randomize Compose             | OFF (it renames services/volumes)                                  |
| Fresh volumes / Delete volumes| **NEVER** (runs `docker compose down --volumes` and destroys data) |

**Web Server → Daily Docker Cleanup**

Either setting is safe now that images are always rebuilt. Turning it **off** avoids full rebuilds
after each nightly prune, and its prune never touches volumes.

**Domains** (HTTPS on, certificate provider Let's Encrypt)

| Service  | Host                    | Container port | Path |
| -------- | ----------------------- | -------------- | ---- |
| `web`    | `nppdhanaura.in`       | `3001`         | `/`  |
| `web`    | `www.nppdhanaura.in` (optional, if DNS exists) | `3001` | `/` |
| `portal` | `portal.nppdhanaura.in`  | `3000`         | `/`  |

DNS A/AAAA records for each host must point at the Dokploy server before Let's Encrypt can issue
certificates. Do not add domains for `api`, `postgres` or `redis`.

> Check the hostnames: the citizen site is `nppdhanaura.in` and the portal is
> `portal.nppdhanaura.in` — **both with two p**. `portal.npdhanaura.in` (one p) does not exist in
> DNS. `PUBLIC_WEB_URL` / `PUBLIC_PORTAL_URL` must match the Dokploy domains exactly, because the
> API origin allow-list (`CORS_ORIGIN`), Secure cookies, password-reset links and the Atom
> return/callback URLs are derived from them. A mismatch makes every staff login fail with
> **"Request origin is not allowed"** (see §6).

---

## 3. Environment variables (Dokploy → Environment)

Dokploy writes these to `.env` beside the compose file. Compose reads them for interpolation, and
the `api` service also loads the file through `env_file`. Portal and web do **not** load `.env`.
Start from `.env.dokploy.example` (same values as `.env.production.example`).

### Required

| Variable              | Example / rule                                                    | Used by               |
| --------------------- | ----------------------------------------------------------------- | --------------------- |
| `PUBLIC_WEB_URL`      | `https://nppdhanaura.in` (no trailing slash)                     | api CORS + Atom URLs, web `SITE_URL`, portal links |
| `PUBLIC_PORTAL_URL`   | `https://portal.nppdhanaura.in`                                    | api `PUBLIC_APP_URL`/CORS, portal |
| `POSTGRES_USER`       | `nppdhanaura`                                                     | postgres, api         |
| `POSTGRES_PASSWORD`   | strong; any character except `$` and whitespace (percent-encoded by the entrypoint) | postgres, api |
| `POSTGRES_DB`         | `nppdhanaura`                                                     | postgres, api         |
| `REDIS_PASSWORD`      | strong; any character except `$` and whitespace                   | redis, api            |
| `SESSION_SECRET`      | ≥ 32 chars, `openssl rand -base64 48`                             | api                   |
| `SEED_ADMIN_EMAIL`    | Super Admin login (alias `SUPER_ADMIN_EMAIL`)                     | api seed (idempotent) |
| `SEED_ADMIN_PASSWORD` | strong (alias `SUPER_ADMIN_PASSWORD`); used only when the account is first created | api seed |

If any of the first seven are missing, `docker compose config` / `up` stops with
`<VAR> is required`. If the seed admin is missing, the API exits at startup with a clear message.

**Never change `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` on an existing deployment.**
Postgres only reads them on first initialisation of the volume. Changing them afterwards
makes `DATABASE_URL` wrong while the data stays untouched.

### Payment gateway (NTT Atom), runtime only and never baked into images

**Default: online payments disabled.** `PAYMENT_PROVIDER` defaults to `disabled` in
`docker-compose.prod.yml`, so the stack starts without any `ATOM_*` variable. Citizens see
"Online payment is currently unavailable, please pay at the office". Payment initiation returns
503, gateway callbacks are rejected (`PAYMENT_GATEWAY_DISABLED`), and offline counter collection
is unchanged. Production never falls back to the sandbox provider.

> **Upgrading a Dokploy deployment that already takes online payments:** add
> `PAYMENT_PROVIDER=atom` to the Environment tab **before** redeploying. The old default was
> `atom`, and the new default is `disabled`. Keep the existing `ATOM_*` values. Redeploying does
> not overwrite them.

To enable: `PAYMENT_PROVIDER=atom` plus `ATOM_BASE_URL`, `ATOM_MERCH_ID`, `ATOM_PASSWORD`,
`ATOM_API_SECRET_KEY`, `ATOM_AES_REQUEST_KEY`, `ATOM_RESP_HASH_KEY` (required). Optional:
`ATOM_AES_REQUEST_IV`, `ATOM_AES_RESPONSE_KEY`, `ATOM_AES_RESPONSE_IV`, `ATOM_REQ_HASH_KEY`,
`ATOM_PRODUCT`, `ATOM_AUTH_URL`, `ATOM_CHECKOUT_ENV`, `ATOM_CHECKOUT_CDN`. Omit unused keys
rather than leaving them blank. If any required key is missing, the API logs
`Online payments: DISABLED (PAYMENT_PROVIDER=atom but missing …)` and stays disabled. Check the
log for `Online payments: ENABLED (NTT Atom)`. The web pay button is additionally disabled in
production builds until the guard in `apps/web/components/propertytax/dues-page.tsx` is removed.
See "Activating online payments later" in [`hostinger.md`](hostinger.md#activating-online-payments-later).

Derived by Compose / the API entrypoint. **Do not set these in Dokploy** (Compose overrides them
anyway): `DATABASE_URL`, `REDIS_URL`, `CORS_ORIGIN`, `PUBLIC_APP_URL`, `NEXT_PUBLIC_APP_URL`,
`NEXT_PUBLIC_CITIZEN_WEB_URL`, `SITE_URL`, `API_INTERNAL_URL`, `ATOM_RETURN_URL`
(`${PUBLIC_WEB_URL}/propertytax/payment/return`) and `ATOM_CALLBACK_URL`
(`${PUBLIC_WEB_URL}/api/v1/payments/gateway/callback`, which web proxies to Nest).
Register both URLs with NTT Atom when activating.

### Optional

| Variable                                          | Default                  |
| ------------------------------------------------- | ------------------------ |
| `IMAGE_TAG`                                       | `latest` (set a unique value if a staging stack shares the server) |
| `API_BUILD_ID`                                    | `production` (shown in `/api/v1/health`) |
| `SESSION_COOKIE_NAME`                             | `nppdhanaura_session`    |
| `SESSION_IDLE_TIMEOUT_SECONDS` / `SESSION_ABSOLUTE_TIMEOUT_SECONDS` | `1800` / `604800` |
| `CSRF_COOKIE_NAME`                                | `csrf_token`             |
| `ARGON2_MEMORY_KB` / `ARGON2_TIME_COST` / `ARGON2_PARALLELISM` | `19456` / `2` / `1` |
| `REQUEST_BODY_LIMIT` / `IMPORT_MAX_FILE_SIZE_MB`  | `25mb` / `50` — JSON vs multipart Excel/attachments |
| `PUBLIC_DISCLOSE_COLLECTIONS`                     | `false`                  |
| `WEB_REVALIDATE_SECRET`                           | unset                    |
| `SEED_ADMIN_RESET_PASSWORD`                       | unset (`true` for one deploy resets the Super Admin password, see §7) |
| `PORTAL_API_UPLOAD_TIMEOUT_MS`                    | built-in default         |

### How each derived value reaches its container

| Container | Variable | Value |
| --------- | -------- | ----- |
| api | `CORS_ORIGIN` | `${PUBLIC_PORTAL_URL},${PUBLIC_WEB_URL}` — exact-match Origin/Referer allow-list for every POST/PUT/PATCH/DELETE |
| api | `PUBLIC_APP_URL` | `${PUBLIC_PORTAL_URL}` — the staff portal (Secure cookies, HSTS, reset links). Never the citizen site |
| api | `PUBLIC_WEB_URL` | citizen site (Atom return redirect) |
| api | `DATABASE_URL` / `REDIS_URL` | built by `docker/api-entrypoint.sh` from `POSTGRES_*` / `REDIS_PASSWORD`, percent-encoded |
| portal | `NEXT_PUBLIC_APP_URL` | `${PUBLIC_PORTAL_URL}` (build arg + runtime) |
| portal | `NEXT_PUBLIC_CITIZEN_WEB_URL` | `${PUBLIC_WEB_URL}` (build arg + runtime) |
| portal, web | `API_INTERNAL_URL` | `http://nppdhanaura-api:4000` — server-side only |
| web | `SITE_URL` | `${PUBLIC_WEB_URL}` (build arg + runtime) |

At startup the API refuses to boot in production if `CORS_ORIGIN` contains a wildcard, a path or
an `http://` entry, if it does not contain `PUBLIC_APP_URL` / `PUBLIC_WEB_URL`, or if
`DATABASE_URL` / `REDIS_URL` are malformed. It logs `Trusted origins: …` once it is listening.

---

## 4. Data protection

* Persistent named volumes (keys unchanged, so existing data is reused):
  * `nppdhanaura_pg_data` (all municipal tax data, ledgers, receipts, payments)
  * `nppdhanaura_redis_data` (sessions, AOF)
  * `nppdhanaura_uploads` (uploaded documents, imports; `STORAGE_DIR=/app/uploads`)

  On the server they are named `<appName>_<key>`, e.g.
  `ringerlabs-dhanaura-apps_nppdhanaura_pg_data`. **Do not rename the Dokploy app** (`appName`
  is the Compose project name). A new name means new, empty volumes.
* Never run `docker compose down -v`, `docker volume prune`, or use Dokploy's *Fresh volumes* /
  *Delete volumes*.
* Migrations run as `prisma migrate deploy` on each API start. That command only applies pending,
  committed migrations, never resets or drops, and runs after a self-heal script that only acts
  on the known failed `20260916140000_survey_property_type` row.
* Back up before every deploy and **before every ward import**, when the counter is closed. This
  script restores the backup into a throwaway container and compares every table and the money
  totals. Go on only if the last line says `VERIFIED`:

  ```bash
  PG_CONTAINER=$(docker ps -q -f "label=com.docker.compose.project=ringerlabs-dhanaura-apps" -f "label=com.docker.compose.service=postgres") \
    bash scripts/backup-db.sh /opt/backups
  ```

* A plain backup, without the check:

  ```bash
  docker exec $(docker ps -qf "label=com.docker.compose.project=ringerlabs-dhanaura-apps" -f "label=com.docker.compose.service=postgres") \
    sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > nppdhanaura-$(date +%F-%H%M).dump
  ```

---

## 5. Deploy and verify

1. Push to `main` (or press **Deploy** in Dokploy).
2. The Dokploy log should show `Building api` / `portal` / `web`, then the images
   `nppdhanaura-api:latest` etc., then `Container ... Healthy` for postgres, redis, api, then
   `Started` for portal and web.
3. On the server:

   ```bash
   P=ringerlabs-dhanaura-apps            # Dokploy appName
   docker compose -p $P ps               # 5 services, api/postgres/redis/portal/web healthy
   docker images | grep nppdhanaura-     # 3 app images
   docker compose -p $P logs api --tail 50   # "Running database migrations..." then Nest listening
   docker compose -p $P exec api node -e "fetch('http://127.0.0.1:4000/api/v1/health/ready').then(async r=>{console.log(r.status, await r.text())})"
   ```

4. From outside:
   * `https://nppdhanaura.in/` → citizen site 200
   * `https://nppdhanaura.in/api/v1/health` → JSON `success: true` (web → api rewrite, the same
     path the Atom callback uses)
   * `https://portal.nppdhanaura.in/login` → department login, sign in, dashboard loads
   * `https://portal.nppdhanaura.in/api/v1/health` → JSON via portal BFF

### Health endpoints

| Endpoint                      | Meaning                                   | Used by                      |
| ----------------------------- | ----------------------------------------- | ---------------------------- |
| `GET /api/v1/health/live`     | Nest process up                           | api container healthcheck    |
| `GET /api/v1/health/ready`    | routes registered + Postgres + Redis OK   | ops / monitoring (503 if not)|
| `GET /` on :3000 / :3001      | Next.js server responding (< 500)         | portal / web healthchecks    |

### Local / staging reproduction of the Dokploy deploy

```bash
git clone <repo> /tmp/nppd && cd /tmp/nppd
cp .env.production.example .env   # fill CHANGE_ME values with throwaway secrets
docker compose -p nppd-staging -f docker-compose.prod.yml config --quiet
docker compose -p nppd-staging -f docker-compose.prod.yml build api portal web
docker compose -p nppd-staging -f docker-compose.prod.yml up -d --build --remove-orphans
docker compose -p nppd-staging -f docker-compose.prod.yml ps
# tear down WITHOUT -v to keep volumes, or remove the staging project's volumes explicitly
docker compose -p nppd-staging -f docker-compose.prod.yml down
```

---

## 6. Staff login fails with "Request origin is not allowed"

### Root cause (December 2026 incident)

`PUBLIC_PORTAL_URL` was set to `https://portal.npdhanaura.in` (one **p**, copied from an old
template). That host does not exist in DNS; the real portal is `https://portal.nppdhanaura.in`.
Compose derived `CORS_ORIGIN=https://portal.npdhanaura.in,https://nppdhanaura.in`, the browser
sent `Origin: https://portal.nppdhanaura.in`, and the exact-match check rejected it:

* `apps/api/src/common/origin-validation.middleware.ts` → `OriginValidationMiddleware.use()`
  (global middleware for every POST/PUT/PATCH/DELETE; this is what returned the 403), backed by
* `apps/api/src/auth/session-options.ts` → `resolveTrustedOrigins()` / `isTrustedOrigin()`
  (the same check is repeated in `AuthController.guardTrustedOrigin()`).

Verified against production: `Origin: https://portal.nppdhanaura.in` → `INVALID_ORIGIN`;
`Origin: https://portal.npdhanaura.in` and `https://nppdhanaura.in` → accepted.
The reverse proxy was not involved: the check compares only the browser `Origin` (or `Referer`)
with `CORS_ORIGIN`; `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto` and the internal HTTP hop
portal → `http://nppdhanaura-api:4000` do not affect it. The portal BFF forwards the browser's
`Origin` unchanged and sets `X-Forwarded-Proto` from Traefik so Secure cookies keep working.

### Fix

Dokploy → Environment: `PUBLIC_PORTAL_URL=https://portal.nppdhanaura.in` (and
`PUBLIC_WEB_URL=https://nppdhanaura.in`), Domains: `portal.nppdhanaura.in` → `portal:3000`.
Redeploy (the portal image is rebuilt because `NEXT_PUBLIC_APP_URL` is compiled in).

### Diagnose any future occurrence

```bash
P=ringerlabs-dhanaura-apps
docker logs $(docker ps -qf "label=com.docker.compose.project=$P" -f "label=com.docker.compose.service=api") 2>&1 \
  | grep -E "Trusted origins|OriginValidation"
# Trusted origins: https://portal.nppdhanaura.in, https://nppdhanaura.in
# WARN [OriginValidation] Rejected POST /api/v1/auth/login: origin "https://..." (x-forwarded-host "...") is not in CORS_ORIGIN [...]
```

`node scripts/deploy-preflight.mjs --target dokploy --env-file .env` also fails when a public host
does not resolve in DNS.

---

## 7. Credential rotation (no data loss)

Rules for every step: never use *Fresh volumes* / *Delete volumes*, never `down -v`, never
`prisma migrate reset`. Generate secrets with `openssl rand -hex 32` (hex never contains `$`).
Type secrets only into the Dokploy Environment or interactive prompts, never on a command line
(shell history) or in chat/tickets. No step below prints a secret.

Set these once in an SSH session on the server:

```bash
P=ringerlabs-dhanaura-apps   # Dokploy appName = Compose project
svc() { docker ps -qf "label=com.docker.compose.project=$P" -f "label=com.docker.compose.service=$1"; }
```

### 7.0 Backup first (always)

```bash
docker exec $(svc postgres) sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > nppdhanaura-$(date +%F-%H%M).dump
ls -lh nppdhanaura-*.dump   # must be non-empty; copy it off the server
```

### 7.1 PostgreSQL password

Postgres stores the password inside the data volume; `POSTGRES_PASSWORD` is read only when the
volume is first created. So change it **in the database first**, then in Dokploy.

1. Backup (7.0).
2. Change the role password interactively (local socket auth inside the container, no old
   password needed, nothing echoed or logged):
   ```bash
   docker exec -it $(svc postgres) sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\password $POSTGRES_USER"'
   ```
   Existing API connections stay open; only new connections need the new password.
3. Immediately set the same value as `POSTGRES_PASSWORD` in Dokploy → Environment → **Save** →
   **Deploy**. The API container is recreated and the entrypoint builds a new, percent-encoded
   `DATABASE_URL`.
4. Verify: API log shows `PostgreSQL is ready.` and `/api/v1/health/ready` returns 200.

Rollback: run step 2 again with the old password and restore the old Environment value.
Data is never touched.

### 7.2 Redis password

Redis takes the password from the container command, and its data (AOF) lives in the
`nppdhanaura_redis_data` volume.

1. Set the new `REDIS_PASSWORD` in Dokploy → Environment → **Save** → **Deploy**.
2. Compose recreates `redis` (same volume) and `api` (new encoded `REDIS_URL`). Expect a few
   seconds of API downtime while `api` waits for Redis to become healthy.
3. Verify: API log shows `Redis is ready.` and `/api/v1/health/ready` returns 200. Sessions
   survive (they are stored in Postgres; Redis is the cache).

### 7.3 Session secret

`SESSION_SECRET` keys the HMAC of every session and password-reset token. Rotating it signs out
all staff and invalidates outstanding reset links; no data changes.

1. Set a new `SESSION_SECRET` (`openssl rand -base64 48`, at least 32 characters, no `$`) →
   **Save** → **Deploy**.
2. Staff sign in again. Old cache entries in Redis become unreachable and expire on their own.

Rotate it whenever a secret may have leaked, and after staff with server access leave.

### 7.4 Super Admin password

The seed creates the Super Admin once and no longer overwrites an existing password on restart.

* **Normal rotation:** sign in to the portal → Settings → Profile → change password →
  "Sign out all other sessions". Then update `SEED_ADMIN_PASSWORD` in Dokploy to the new value
  so the template matches (it is not applied to the existing account).
* **Recovery (password lost):** set `SEED_ADMIN_PASSWORD=<new>` and
  `SEED_ADMIN_RESET_PASSWORD=true` → **Deploy** → sign in → **remove**
  `SEED_ADMIN_RESET_PASSWORD` → **Deploy** again (otherwise every restart resets the password;
  the preflight warns about this). Then use "Sign out all other sessions".

The seed logs only the Super Admin e-mail, never the password or its hash.

---

## 8. Safe redeployment

1. Backup (7.0) if the release contains new migrations or you are rotating credentials.
2. Dokploy → Environment: compare with the template in §9. Remove any `DATABASE_URL`,
   `REDIS_URL`, `CORS_ORIGIN`, `PUBLIC_APP_URL`, `API_INTERNAL_URL` lines (Compose overrides them,
   but they cause confusion).
3. Optional, on the server in the Dokploy compose directory:
   `node scripts/deploy-preflight.mjs --target dokploy --env-file .env`
4. Press **Deploy** (Command field empty; never *Fresh volumes*). Dokploy runs
   `up -d --build --remove-orphans`; volumes are reused.
5. Verify:
   ```bash
   docker logs $(svc api) 2>&1 | grep -E "Environment validation passed|Trusted origins|API listening"
   curl -s https://portal.nppdhanaura.in/api/v1/health      # success: true
   curl -s https://nppdhanaura.in/api/v1/health             # success: true
   # Origin check: wrong origin must be rejected, the portal origin must reach CSRF validation
   curl -s -X POST -H 'content-type: application/json' -H 'Origin: https://evil.example' -d '{}' https://portal.nppdhanaura.in/api/v1/auth/forgot-password
   #   -> INVALID_ORIGIN
   curl -s -X POST -H 'content-type: application/json' -H 'Origin: https://portal.nppdhanaura.in' -d '{}' https://portal.nppdhanaura.in/api/v1/auth/forgot-password
   #   -> CSRF_VALIDATION_FAILED (expected without a CSRF cookie: the origin was accepted)
   ```
6. Browser: `https://portal.nppdhanaura.in/login` → Super Admin sign-in → dashboard → reload
   (session persists) → sign out. Repeat with a clerk account. Record one offline property-tax
   and one water-tax receipt only if the office approves test transactions.

---

## 9. Dokploy Environment template (copy-paste)

The same template is committed as `.env.dokploy.example`. Replace every `CHANGE_ME`. Keep the
existing values of `POSTGRES_USER`, `POSTGRES_DB` and the current passwords unless you are
rotating them as described in §7.

Secret generation (run on a trusted machine; paste into Dokploy, do not commit):

```bash
openssl rand -hex 32          # POSTGRES_PASSWORD / REDIS_PASSWORD (hex never contains $)
openssl rand -base64 48       # SESSION_SECRET
openssl rand -base64 24       # SEED_ADMIN_PASSWORD
```

Store **raw** passwords. The API entrypoint percent-encodes reserved URL characters once.
Do not paste a pre-encoded password into `POSTGRES_PASSWORD` or `REDIS_PASSWORD`.

```dotenv
NODE_ENV=production

# Public origins (must equal the Dokploy Domains and DNS; both two p)
PUBLIC_WEB_URL=https://nppdhanaura.in
PUBLIC_PORTAL_URL=https://portal.nppdhanaura.in

# PostgreSQL (do not change on an existing volume except via §7.1)
POSTGRES_USER=nppdhanaura
POSTGRES_PASSWORD=CHANGE_ME_postgres_password
POSTGRES_DB=nppdhanaura

# Redis
REDIS_PASSWORD=CHANGE_ME_redis_password

# Sessions
SESSION_SECRET=CHANGE_ME_openssl_rand_base64_48
SESSION_COOKIE_NAME=nppdhanaura_session
SESSION_IDLE_TIMEOUT_SECONDS=1800
SESSION_ABSOLUTE_TIMEOUT_SECONDS=604800
CSRF_COOKIE_NAME=csrf_token
ARGON2_MEMORY_KB=19456
ARGON2_TIME_COST=2
ARGON2_PARALLELISM=1

# Super Admin (created once; see §7.4)
SEED_ADMIN_EMAIL=CHANGE_ME_admin_email
SEED_ADMIN_NAME=Super Admin
SEED_ADMIN_PASSWORD=CHANGE_ME_admin_password
# SEED_ADMIN_RESET_PASSWORD=true

# Limits / disclosure
# REQUEST_BODY_LIMIT is JSON/urlencoded only. 50 MB Excel uploads are multipart
# and use IMPORT_MAX_FILE_SIZE_MB (Multer + portal BFF).
REQUEST_BODY_LIMIT=25mb
IMPORT_MAX_FILE_SIZE_MB=50
PUBLIC_DISCLOSE_COLLECTIONS=false

# Online payments: offline only. Existing online-payment deployments: PAYMENT_PROVIDER=atom + ATOM_*
PAYMENT_PROVIDER=disabled
```

---

## 10. Production build and redeploy

On the Dokploy server, from the Compose project directory (or press **Deploy**):

```bash
# Keep volumes. Never: docker compose down -v, Fresh volumes, prisma migrate reset.
docker compose -f docker-compose.prod.yml --env-file .env config --quiet
docker compose -f docker-compose.prod.yml --env-file .env build
docker compose -f docker-compose.prod.yml --env-file .env up -d --build --remove-orphans
```

Dokploy itself runs `compose -p <app> -f docker-compose.prod.yml up -d --build --remove-orphans`.
Leave the Command field empty.

Backup first when the release contains migrations or credential rotation (§4, §7.0).

---

## 11. Migration troubleshooting

Normal production path: API container start → `docker/api-entrypoint.sh` →
`prisma migrate deploy`. That command is forward-only.

Historical failure: `20260916140000_survey_property_type` originally ran
`ALTER TABLE "Survey"`. The real table is `@@map("survey")` → `"survey"`. The committed
SQL is now:

```sql
ALTER TABLE "survey" ADD COLUMN IF NOT EXISTS "propertyType" TEXT;
```

Startup recovery (`apps/api/scripts/resolve-failed-survey-property-type-migration.mjs`):

* no `_prisma_migrations` table → no-op
* no failed row → no-op
* failed + `propertyType` missing → `migrate resolve --rolled-back` so deploy can apply the corrected SQL
* failed + `propertyType` TEXT NULL → `migrate resolve --applied` only after that column check
* unexpected schema or on-disk SQL still quoting `"Survey"` → exit 1, do not resolve

Never mark a migration applied without verifying the live column. Never run
`prisma migrate reset`, `prisma db push --force-reset`, `DROP DATABASE`, or delete
`_prisma_migrations` rows by hand.

Inspect:

```bash
docker compose -p ringerlabs-dhanaura-apps exec api \
  ./node_modules/.bin/prisma migrate status --schema=prisma/schema.prisma
docker compose -p ringerlabs-dhanaura-apps exec postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name='survey' AND column_name='propertyType';"
```

---

## 12. Font and Turbopack troubleshooting

If `pnpm --filter portal build` or `pnpm --filter web build` fails with
`next/font/google` / `@vercel/turbopack-next/internal/font/google/font`:

1. Confirm the layout files import `./fonts` (`next/font/local`), not `next/font/google`.
2. Confirm the WOFF2 files listed in §0 exist in the Git checkout Dokploy builds.
3. Confirm `.dockerignore` does not exclude `*.woff2` (it does not).
4. Rebuild without relying on Google: the Dockerfiles already comment that the font
   files are local.

Do not add a network allow-list for `fonts.googleapis.com` as the fix.

Excel uploads of up to 50 MB are multipart. `REQUEST_BODY_LIMIT=25mb` applies only to JSON and
urlencoded bodies. Nest Multer and the portal BFF accept `IMPORT_MAX_FILE_SIZE_MB` (default 50)
plus 2 MB of multipart overhead. Confirm the Dokploy/Traefik reverse proxy allows at least 52 MB
request bodies. A proxy 413 on a valid workbook is a reverse-proxy limit, not a Nest JSON limit.

---

## 13. Rollback

Application rollback (code only):

1. Backup Postgres (§7.0). Keep volumes.
2. In Dokploy, redeploy the previous known-good Git commit.
3. Confirm `/api/v1/health/ready`, portal `/login`, and website `/`.

Database rollback after a bad migration is **restore from the backup**, not
`migrate reset`:

```bash
# Example restore into the existing Postgres container. Stop the API first.
docker compose -p ringerlabs-dhanaura-apps stop api portal web
docker compose -p ringerlabs-dhanaura-apps exec -T postgres \
  pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists < nppdhanaura-YYYY-MM-DD-HHMM.dump
docker compose -p ringerlabs-dhanaura-apps start api portal web
```

`--clean` drops objects in the target database. Use it only with a verified dump and
office approval. Never `docker compose down -v`.

---

## 14. Production smoke test

* `docker compose -p <app> ps` — postgres, redis, api, portal, web healthy / running
* API logs: `Environment validation passed`, `PostgreSQL is ready`, `Redis is ready`, `API listening`
* `https://nppdhanaura.in/` loads; Hindi toggle still renders Devanagari
* `https://nppdhanaura.in/api/v1/health` → `success: true`
* `https://portal.nppdhanaura.in/login` loads; page source / Network shows `/_next/static/media/*.woff2` 200, no `fonts.gstatic.com`
* Super Admin sign-in, dashboard, sign-out
* Excel import of a **valid** workbook under 50 MB (office-approved file)
* Offline property-tax / water-tax collection only if the office approves a test receipt
* Confirm online payment remains unavailable unless `PAYMENT_PROVIDER=atom` is intentional

