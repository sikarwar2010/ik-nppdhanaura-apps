# NPP Dhanaura — Hostinger VPS deployment

Files: `docker-compose.hostinger.yml` (pull-only stack), `.env.hostinger.example` (template),
`.github/workflows/release-images.yml` (builds and publishes images), `scripts/deploy-preflight.mjs`,
`docker-compose.hostinger.build.yml` (optional: build on the VPS instead of pulling).

| Service    | Image                                         | Network            | Published              | Purpose                                   |
| ---------- | --------------------------------------------- | ------------------ | ---------------------- | ----------------------------------------- |
| `caddy`    | `caddy:2-alpine` (official)                   | edge               | **80, 443 (+443/udp)** | HTTPS, certificates, HTTP→HTTPS           |
| `web`      | `ghcr.io/sikarwar2010/nppdhanaura-web:<tag>`    | edge               | –                      | citizen site, `nppdhanaura.in`           |
| `portal`   | `ghcr.io/sikarwar2010/nppdhanaura-portal:<tag>` | edge               | –                      | department portal, `portal.nppdhanaura.in` |
| `api`      | `ghcr.io/sikarwar2010/nppdhanaura-api:<tag>`    | edge + backend     | –                      | NestJS, alias `nppdhanaura-api:4000`      |
| `postgres` | `postgres:16-alpine`                          | backend (internal) | –                      | data                                      |
| `redis`    | `redis:7-alpine`                              | backend (internal) | –                      | sessions, rate limits                     |

`backend` is an `internal: true` network: Postgres and Redis have no published ports and no
internet egress. Only Caddy publishes ports. Online payments are **disabled** (see section 6).

---

## 1. Root causes (confirmed)

### 1a. `Image nppdhanaura-api:latest Skipped … No such image`

```text
Image nppdhanaura-api:latest Skipped No image to be pulled
Error response from daemon: No such image: nppdhanaura-api:latest
```

Hostinger Docker Manager **pulls images and creates containers. It does not build.** The
previous compose file had `build:` sections and an `image: nppdhanaura-api:latest` that exists
in no registry. Compose skips the pull for a service that has `build:` or `pull_policy: build`,
and Docker Manager's `up` step does not build. The container then references an image that was
never created. Reproduced locally with exactly that sequence:

```bash
docker compose -f old-compose.yml pull          # "Image nppdhanaura-api:latest Skipped"
docker compose -f old-compose.yml up -d --no-build
# Error response from daemon: No such image: nppdhanaura-api:latest
```

`pull_policy: build` cannot fix this, because nothing in that flow ever builds.

**Fix:** images are built once by GitHub Actions and published to GitHub Container Registry
(GHCR). `docker-compose.hostinger.yml` contains **no `build:`**. Every service pulls a published
image, so the file works when pasted into Docker Manager, when loaded from a GitHub URL, or
through the CLI. CI enforces this: `deploy-config.yml` fails if `build:` reappears.

### 1b. Earlier: blank variables / postgres unhealthy

`${VAR}` in a compose file is **interpolation**. It is resolved from the Docker Manager
Environment panel, the project `.env`, or `--env-file`, never from `env_file:`. Hostinger copied
`.env.example` (local-dev values only) to `.env`, so `POSTGRES_PASSWORD` was blank and Postgres
refused to initialise. Every critical variable is now `${VAR:?… is required}`. A missing value
stops the deploy at config time with that message, before any container or volume is created.

### 1c. Mandatory NTT Atom configuration

The previous stack required `ATOM_*` and `PAYMENT_PROVIDER=atom`. NTT Atom credentials are not
yet available, so the stack could not start honestly. Online payments now have an explicit
**disabled** mode (default). The API starts without any gateway variables, and offline counter
collection is unchanged.

---

## 2. Release images (GitHub Actions → GHCR)

`.github/workflows/release-images.yml` runs on every push to `main`, on tags `vX.Y.Z`, and
manually (Actions → *Release images* → *Run workflow*). It:

1. builds `api`, `portal` and `web` from `docker/*.Dockerfile`. The public URLs are compiled into
   the Next.js bundles: `NEXT_PUBLIC_*`, `SITE_URL`, and the `/api/*` rewrite to
   `http://nppdhanaura-api:4000`. Public URLs only, never secrets;
2. pushes `ghcr.io/<owner>/nppdhanaura-<app>` with tags:
   * `sha-<7 chars>`: **immutable; use this in production**
   * `vX.Y.Z` on git tags, `latest` for the newest `main` build;
3. pulls the published images back, starts the Hostinger stack exactly as Docker Manager does
   (`pull`, then `up --no-build`, with no payment variables), and smoke-tests web, portal, the
   API readiness endpoint and the disabled payment callback through Caddy.

The domains compiled into the images come from repository variables `PUBLIC_WEB_URL` /
`PUBLIC_PORTAL_URL` (Settings → Secrets and variables → Actions → Variables). The defaults are
`https://nppdhanaura.in` and `https://portal.nppdhanaura.in`. If a domain changes, update the
variable and release again: the image must be rebuilt.

### One-time: make the packages pullable

GHCR creates new packages as **private**. After the first successful run, do **one** of:

* **Public (simplest):** GitHub → your profile → *Packages* → `nppdhanaura-api` → *Package
  settings* → *Change visibility* → Public. Repeat for `nppdhanaura-portal` and `nppdhanaura-web`.
  The images contain no secrets: all credentials are runtime environment variables.
* **Private:** create a classic PAT with only `read:packages`, then on the VPS:
  `echo <PAT> | docker login ghcr.io -u sikarwar2010 --password-stdin`. Docker Manager uses
  the VPS's Docker credentials.

Check from any machine: `docker pull ghcr.io/sikarwar2010/nppdhanaura-api:sha-<tag>`.

### Architecture

Images are built for **linux/amd64** (`platforms: linux/amd64` in the workflow). Hostinger KVM
VPS plans are x86_64. Confirm on the VPS before the first deploy: `uname -m` must print
`x86_64`. On `aarch64` the containers fail with `exec format error`. In that case add
`linux/arm64` to `platforms` in `release-images.yml` and release again.

### Choosing the tag (required)

`IMAGE_TAG` is **required**. The compose file stops with `IMAGE_TAG is required` instead of
silently using `latest`. Take the tag from a *successful* Release images run (the run's
commit, first 7 characters, e.g. `sha-1a2b3c4`), or from the package page. Every deploy is then
reproducible, and rollback means setting the previous tag. The preflight rejects `latest` and
any tag other than `sha-xxxxxxx` / `vX.Y.Z`.

---

## 3. Deploy with Hostinger Docker Manager

hPanel → VPS → **Docker Manager** → **Compose**.

1. **Compose content.** Either
   * *Compose from URL*:
     `https://github.com/sikarwar2010/ik-nppdhanaura-apps/blob/main/docker-compose.hostinger.yml`
     (private repo: add Hostinger's deploy key to the repository first), or
   * paste the contents of `docker-compose.hostinger.yml` into the editor.
     The file needs no other repository files.
2. **Project name:** `nppdhanaura`. Volume names are fixed, so the name does not affect data.
3. **Environment:** paste the filled `.env.hostinger.example` lines (`KEY=value`) **before the
   first deploy**. Required: `PUBLIC_WEB_URL`, `PUBLIC_PORTAL_URL`, `ACME_EMAIL`,
   `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `REDIS_PASSWORD`, `SESSION_SECRET`,
   `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, plus `IMAGE_TAG=sha-…`. If the panel appears only
   after a first attempt, let that attempt fail. It fails at config time with
   `POSTGRES_USER is required` and creates nothing. Then add the values and deploy again.
4. **Deploy.** The log should show the three `ghcr.io/…` images *Pulled* (not *Skipped*), and
   all six containers becoming healthy. The API takes 1–3 minutes on first start
   (migrations + seed). Portal and web wait for it.
5. Verify (section 9).

**Redeploy / update:** set the new `IMAGE_TAG` in the Environment panel and press
*Deploy/Update*. Containers are recreated, and volumes are kept.

**Automation (optional):** Hostinger's GitHub Action `hostinger/deploy-on-vps` drives the same
API (`environment-variables` input). Keep the values in GitHub **Actions secrets**, never in the
repository.

## 4. Deploy with SSH + Compose CLI (alternative, same file)

```bash
ssh root@<vps-ip>
uname -m                               # x86_64 (images are linux/amd64)
docker compose version                 # Compose v2
mkdir -p /opt/nppdhanaura && cd /opt/nppdhanaura
curl -fsSLO https://raw.githubusercontent.com/sikarwar2010/ik-nppdhanaura-apps/main/docker-compose.hostinger.yml
curl -fsSL  https://raw.githubusercontent.com/sikarwar2010/ik-nppdhanaura-apps/main/.env.hostinger.example -o .env.hostinger
chmod 600 .env.hostinger && nano .env.hostinger      # replace every CHANGE_ME, set IMAGE_TAG

C="docker compose --env-file .env.hostinger -f docker-compose.hostinger.yml"
$C config --quiet
$C pull
$C up -d --no-build
$C ps                                  # 6 services healthy
```

Optional preflight (needs a repository checkout; never prints values):
`node scripts/deploy-preflight.mjs --env-file .env.hostinger`, or without Node on the host:
`docker run --rm -v "$PWD":/w -w /w node:22-alpine node scripts/deploy-preflight.mjs --env-file .env.hostinger --skip-docker`.

Redeploy: edit `IMAGE_TAG`, then `$C pull && $C up -d --no-build`.

Building on the VPS instead of pulling, for emergencies only. This needs a full checkout, and
`IMAGE_TAG` must still be set (any value, e.g. `local`):
`docker compose --env-file .env.hostinger -f docker-compose.hostinger.yml -f docker-compose.hostinger.build.yml up -d --build`.

---

## 5. Environment variables

Template: `.env.hostinger.example`. Nothing else is needed for the payment-disabled deployment.
The compose file maps every variable the API needs **explicitly** (no `env_file`), so it does
not depend on Compose's optional-`env_file` syntax, and no stray `.env` value written by the
panel can reach a container. Optional API settings that are not mapped (`ARGON2_*`,
`SESSION_*_TIMEOUT_SECONDS`, `CSRF_COOKIE_NAME`, `STORAGE_SIGNING_SECRET`, `WEB_REVALIDATE_*`)
use the API's built-in defaults.

| Group | Variable | Required | Notes |
| --- | --- | --- | --- |
| Domains | `PUBLIC_WEB_URL` | yes | `https://nppdhanaura.in`: Caddy site, web `SITE_URL`, CORS |
| | `PUBLIC_PORTAL_URL` | yes | `https://portal.nppdhanaura.in`: Caddy site, `PUBLIC_APP_URL`, CORS |
| | `ACME_EMAIL` | yes | Let's Encrypt account e-mail |
| PostgreSQL | `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | yes | applied only when the volume is first initialised |
| Redis | `REDIS_PASSWORD` | yes | |
| Sessions | `SESSION_SECRET` | yes | ≥ 32 chars (`openssl rand -base64 48`) |
| | `SESSION_COOKIE_NAME` | no | `nppdhanaura_session` (same value on api and portal) |
| Super Admin | `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` (≥ 8), `SEED_ADMIN_NAME` | email+password yes | created on first start; an existing Super Admin keeps its portal password |
| | `SEED_ADMIN_RESET_PASSWORD` (`false`) | no | `true` for one deploy resets the existing Super Admin to `SEED_ADMIN_PASSWORD`, then remove it |
| Limits | `REQUEST_BODY_LIMIT` (`25mb`), `IMPORT_MAX_FILE_SIZE_MB` (`50`) | no | |
| Disclosure | `PUBLIC_DISCLOSE_COLLECTIONS` (`false`) | no | show collection totals on the citizen site |
| Release | `IMAGE_TAG` | **yes** | immutable `sha-xxxxxxx` from a successful Release images run |
| | `IMAGE_REPOSITORY` (`ghcr.io/sikarwar2010`) | no | |
| Edge | `HTTP_PORT` (80), `HTTPS_PORT` (443), `CADDY_GLOBAL_OPTIONS` (empty) | no | `local_certs` only for staging without DNS |
| Derived | `DATABASE_URL`, `REDIS_URL`, `CORS_ORIGIN`, `PUBLIC_APP_URL`, `API_INTERNAL_URL`, `STORAGE_DIR` | – | set by compose / entrypoint. **Do not set** |

**Passwords with special characters.** The API receives database and Redis credentials as
separate parts. `docker/api-entrypoint.sh` builds `DATABASE_URL` / `REDIS_URL` with
`encodeURIComponent`, then removes the plain passwords from the process environment. `@ : / # ?
% &` and spaces are safe (tested). Avoid `$`: Compose expands it in env files and the panel,
unless the whole value is single-quoted.

**Do not change `POSTGRES_*` after the first start.** Postgres ignores them once the volume is
initialised, and the API then fails with `password authentication failed`. To rotate, run
`ALTER USER … PASSWORD …` inside Postgres first, then update the variable. The full,
zero-data-loss rotation procedure (Postgres, Redis, session secret, Super Admin) is in
[dokploy.md § Credential rotation](dokploy.md#7-credential-rotation-no-data-loss); the
commands are identical with `docker compose --env-file .env.hostinger -f docker-compose.hostinger.yml`.

## 6. Online payments: disabled mode

`docker-compose.hostinger.yml` fixes `PAYMENT_PROVIDER: disabled` and maps no `ATOM_*` key,
so no NTT Atom credential is read or required. `PAYMENT_PROVIDER` or `ATOM_*` lines in the
Environment panel have no effect (the preflight warns about them). The startup log confirms:

```text
[startup] Online payments: DISABLED (PAYMENT_PROVIDER=disabled). Offline collection is unaffected.
```

What disabled means, enforced in the API rather than only hidden in the UI:

* Citizen site: the dues page shows *"Online payment is currently unavailable. Please pay at
  the Nagar Palika Parishad Dhanaura office collection counter"* (English + Hindi) instead of a
  payment form. The public dues API returns `onlinePaymentEnabled: false`.
* `POST /api/v1/public/property-tax/payments` → HTTP 503 `PAYMENT_GATEWAY_NOT_CONFIGURED`.
  No payment row is created.
* `POST /api/v1/payments/gateway/callback` → rejected with `PAYMENT_GATEWAY_DISABLED`
  before any parsing or database lookup. `gateway/return` goes through the same check and
  only redirects the browser back to the citizen site. A forged "success" callback
  cannot mark anything paid. Successful payments are never simulated.
* Production never falls back to the sandbox provider. `PAYMENT_PROVIDER=sandbox` is rejected at
  startup in production. An unknown value, or `atom` with missing credentials, also means
  disabled.
* Offline counter collection, receipts, ledgers, carry-forward and year-end are unchanged.
  Historical online payment records and all payment code are preserved.

### Activating online payments later

1. Obtain production credentials from NTT Atom and register:
   * Return URL `https://nppdhanaura.in/propertytax/payment/return`
   * Callback URL `https://nppdhanaura.in/api/v1/payments/gateway/callback`
2. Make a reviewed change to `docker-compose.hostinger.yml` (api `environment:`). Replace
   `PAYMENT_PROVIDER: disabled` with the block below, then put the values in the Environment
   panel / `.env.hostinger`:

   ```yaml
      PAYMENT_PROVIDER: atom
      ATOM_BASE_URL: "${ATOM_BASE_URL:?}"          # production endpoint issued by NTT Atom
      ATOM_MERCH_ID: "${ATOM_MERCH_ID:?}"
      ATOM_PASSWORD: "${ATOM_PASSWORD:?}"
      ATOM_API_SECRET_KEY: "${ATOM_API_SECRET_KEY:?}"
      ATOM_AES_REQUEST_KEY: "${ATOM_AES_REQUEST_KEY:?}"
      ATOM_RESP_HASH_KEY: "${ATOM_RESP_HASH_KEY:?}"
      ATOM_RETURN_URL: "${PUBLIC_WEB_URL}/propertytax/payment/return"
      ATOM_CALLBACK_URL: "${PUBLIC_WEB_URL}/api/v1/payments/gateway/callback"
      # Map only what NTT Atom issues. Never map an optional key to a blank value:
      # ATOM_AES_REQUEST_IV, ATOM_AES_RESPONSE_KEY, ATOM_AES_RESPONSE_IV,
      # ATOM_REQ_HASH_KEY, ATOM_PRODUCT, ATOM_AUTH_URL
   ```

   The `ATOM_*` values reach **only the API**. Update the CI check in `deploy-config.yml`
   ("keeps online payments disabled") in the same change.
3. Release a web image with the production-only button guard removed:
   `apps/web/components/propertytax/dues-page.tsx` still disables the pay button when
   `NODE_ENV === "production"`. Remove that condition in the same release that activates the
   gateway, and run the preflight with the new values.
4. Deploy, then check the API log for `Online payments: ENABLED (NTT Atom)`. If it says
   `DISABLED (PAYMENT_PROVIDER=atom but missing …)`, the listed variables did not reach the
   container.
5. Make a real ₹1 payment, confirm the receipt and ledger entry, then announce.

To switch off again: restore `PAYMENT_PROVIDER: disabled` (and drop the `ATOM_*` mappings), then redeploy. Payments that
are already recorded are untouched.

---

## 7. Domains, firewall, HTTPS (manual)

1. DNS: `nppdhanaura.in` → A → VPS IPv4. `portal.nppdhanaura.in` → A → VPS IPv4. Add AAAA
   records if the VPS has IPv6. For `www.nppdhanaura.in`, add a site block to the `CADDYFILE` in
   the compose file and to DNS.
2. hPanel → VPS → **Firewall**: allow TCP 80, TCP 443, UDP 443 and SSH. Do **not** open 3000,
   3001, 4000, 5432 or 6379.
3. Nothing else may listen on 80/443, such as a Hostinger Traefik or Nginx Proxy Manager
   template. Remove it, or set `HTTP_PORT`/`HTTPS_PORT` to free ports and proxy to them.
4. Caddy obtains and renews certificates automatically. It redirects HTTP→HTTPS (308), sets
   HSTS, and forwards `X-Forwarded-For/-Proto/-Host`. Nest trusts the proxy, and session cookies
   are `Secure; HttpOnly; SameSite=Lax`.

Routing: `nppdhanaura.in` → `web:3001` (its `/api/*` is rewritten to the API).
`portal.nppdhanaura.in` → `portal:3000` (its BFF calls the API). The API is never exposed
directly.

## 8. Data protection, backup, restore

Volumes have **fixed names**: `nppdhanaura_prod_pg_data`, `nppdhanaura_prod_redis_data`,
`nppdhanaura_prod_uploads`, `nppdhanaura_prod_caddy_data`, `nppdhanaura_prod_caddy_config`.

* Never `docker compose down -v`, `docker volume prune`, or *delete project with volumes* in
  Docker Manager.
* API startup order: validate env → wait for Postgres → wait for Redis → `prisma migrate deploy`
  (forward-only, never resets) → idempotent seed → start Nest. Readiness is reported at
  `/api/v1/health/ready`. A failed migration stops the API. It is never skipped.

### Volumes left by earlier attempts

Check before the first real deploy:

```bash
docker volume ls | grep -i nppdhanaura
```

* `nppdhanaura_prod_pg_data` already exists (from an earlier Hostinger attempt): Postgres keeps
  the **password it was first initialised with**. Use the same `POSTGRES_*` values as that
  attempt. If the attempt never held real data and you want a fresh start, inspect it first
  (`docker run --rm -v nppdhanaura_prod_pg_data:/d alpine ls /d`) and remove it only once you
  are certain nothing is needed.
* `ik-nppdhanaura-apps_nppdhanaura_pg_data` or similar: created by the failed blank-variable
  attempt with the old compose file. The new stack does not use it. Leave it alone until the
  new deployment is verified.

Backup (daily cron, and **before every release that adds migrations**):

```bash
mkdir -p /opt/backups
docker exec $(docker ps -qf name=postgres -f label=com.docker.compose.project=nppdhanaura) \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > /opt/backups/db-$(date +%F-%H%M).dump
docker run --rm -v nppdhanaura_prod_uploads:/u:ro -v /opt/backups:/b alpine tar czf /b/uploads-$(date +%F-%H%M).tgz -C /u .
```

Restore (API, portal and web stopped):

```bash
docker exec -i <postgres-container> sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' < /opt/backups/db-XXXX.dump
docker run --rm -v nppdhanaura_prod_uploads:/u -v /opt/backups:/b alpine sh -c 'tar xzf /b/uploads-XXXX.tgz -C /u && chown -R 1001:1001 /u'
```

### Moving live data from Dokploy

Copy, do not move. The Dokploy volumes stay untouched as a fallback.

1. Maintenance window. Stop `web` and `portal` on Dokploy so no new transactions arrive.
2. On the Dokploy server: `pg_dump -Fc` from its postgres container, and `tar` the
   `<appName>_nppdhanaura_uploads` volume. `sha256sum` both, then `scp` them to `/opt/backups`
   on Hostinger.
3. On Hostinger, start only `postgres` and `redis`, `pg_restore --no-owner --exit-on-error`,
   untar the uploads into `nppdhanaura_prod_uploads` (`chown -R 1001:1001`), then start the
   rest. The API applies only newer migrations.
4. Compare payment, receipt and ledger counts with the old server, then switch DNS. Keep Dokploy
   stopped, not deleted, until Hostinger has been verified for some days.

## 9. Verification and troubleshooting

```bash
C="docker compose --env-file .env.hostinger -f docker-compose.hostinger.yml"   # CLI deployments
$C ps                                             # 6 healthy
$C logs api --tail 80        # Validating environment → Online payments: DISABLED → migrations → seed → Nest started
$C logs caddy --tail 50      # certificate obtained for both hosts
curl -I http://nppdhanaura.in                                # 308 → https
curl -s https://nppdhanaura.in/api/v1/health/live            # {"status":"ok"...}
curl -s https://nppdhanaura.in/api/v1/health/ready           # postgres/redis true
curl -s https://portal.nppdhanaura.in/api/v1/health            # portal BFF → api
```

Then log in to the portal as Super Admin, record one offline counter payment, and print the
receipt.

| Symptom | Cause / fix |
| --- | --- |
| `Image … Skipped` / `No such image` | an old compose file with `build:`. Use the current `docker-compose.hostinger.yml` |
| `pull access denied` / `unauthorized` for `ghcr.io/…` | package still private (section 2), or wrong `IMAGE_TAG` |
| `manifest unknown` | the tag does not exist. Copy it from the workflow run |
| `required variable X is missing a value` | value not supplied to interpolation. Fill the Environment panel / `--env-file` |
| `password authentication failed` | `POSTGRES_PASSWORD` differs from the one the volume was initialised with (section 8) |
| API exits `Environment validation failed` | the message names the variable. No secrets are printed |
| `bind: address already in use` on 80/443 | another proxy on the VPS (section 7) |
| Caddy `challenge failed` | DNS not pointing at the VPS, or firewall blocks 80/443 |
| Citizen sees "Online payment is currently unavailable" | expected while payments are disabled (section 6) |

### Staging test without DNS (how this file is tested)

```bash
# .env.hostinger with throwaway secrets, plus:
#   HTTP_PORT=8080  HTTPS_PORT=8443  CADDY_GLOBAL_OPTIONS=local_certs  IMAGE_TAG=sha-…
C="docker compose --env-file .env.hostinger -f docker-compose.hostinger.yml"
$C pull && $C up -d --no-build --wait
curl -k --resolve nppdhanaura.in:8443:127.0.0.1 https://nppdhanaura.in:8443/api/v1/health/ready
```
