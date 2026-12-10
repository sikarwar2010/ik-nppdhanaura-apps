# NPP Dhanaura — Dokploy production deployment

Stack (one Compose project, five services):

| Service    | Image                          | Port (internal only) | Public domain                                  |
| ---------- | ------------------------------ | -------------------- | ---------------------------------------------- |
| `postgres` | `postgres:16-alpine`           | 5432                 | none                                           |
| `redis`    | `redis:7-alpine`               | 6379                 | none                                           |
| `api`      | `nppdhanaura-api:<IMAGE_TAG>`  | 4000                 | none (reached via web `/api/*` and portal BFF) |
| `portal`   | `nppdhanaura-portal:<IMAGE_TAG>` | 3000               | `portal.npdhanaura.in` (department portal)     |
| `web`      | `nppdhanaura-web:<IMAGE_TAG>`  | 3001                 | `nppdhanaura.com` (citizen site)               |

`api`, `portal` and `web` are **built on the Dokploy server from this repository** on every
deploy. Nothing is pulled from a registry for them.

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
self-heal → `migrate deploy` → seed → `exec` Nest). Dokploy still passes `DATABASE_URL` /
`REDIS_URL` directly, so its behaviour is unchanged.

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
| `web`    | `nppdhanaura.com`       | `3001`         | `/`  |
| `web`    | `www.nppdhanaura.com` (optional, if DNS exists) | `3001` | `/` |
| `portal` | `portal.npdhanaura.in`  | `3000`         | `/`  |

DNS A/AAAA records for each host must point at the Dokploy server before Let's Encrypt can issue
certificates. Do not add domains for `api`, `postgres` or `redis`.

> Check the hostnames: the citizen site is `nppdhanaura.com` (two **p**) and the portal is
> `portal.npdhanaura.in` (one **p**). `PUBLIC_WEB_URL` / `PUBLIC_PORTAL_URL` must match the
> Dokploy domains exactly, because CORS, cookies and the Atom return/callback URLs are derived
> from them.

---

## 3. Environment variables (Dokploy → Environment)

Dokploy writes these to `.env` beside the compose file. Compose reads them for interpolation, and
the `api`/`portal`/`web` services also load the file through `env_file`. Start from
`.env.production.example`.

### Required

| Variable              | Example / rule                                                    | Used by               |
| --------------------- | ----------------------------------------------------------------- | --------------------- |
| `PUBLIC_WEB_URL`      | `https://nppdhanaura.com` (no trailing slash)                     | api CORS + Atom URLs, web `SITE_URL`, portal links |
| `PUBLIC_PORTAL_URL`   | `https://portal.npdhanaura.in`                                    | api `PUBLIC_APP_URL`/CORS, portal |
| `POSTGRES_USER`       | `nppdhanaura`                                                     | postgres, api         |
| `POSTGRES_PASSWORD`   | strong; **no `@ : / # ?`** (interpolated into `DATABASE_URL`)     | postgres, api         |
| `POSTGRES_DB`         | `nppdhanaura`                                                     | postgres, api         |
| `REDIS_PASSWORD`      | strong; **no `@ : / # ?`**                                        | redis, api            |
| `SESSION_SECRET`      | ≥ 32 chars, `openssl rand -base64 48`                             | api                   |
| `SEED_ADMIN_EMAIL`    | Super Admin login (alias `SUPER_ADMIN_EMAIL`)                     | api seed (idempotent) |
| `SEED_ADMIN_PASSWORD` | strong (alias `SUPER_ADMIN_PASSWORD`)                             | api seed              |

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

Derived by Compose. **Do not set these in Dokploy**: `DATABASE_URL`, `REDIS_URL`, `CORS_ORIGIN`,
`PUBLIC_APP_URL`, `API_INTERNAL_URL`, `ATOM_RETURN_URL`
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
| `REQUEST_BODY_LIMIT` / `IMPORT_MAX_FILE_SIZE_MB`  | `25mb` / `50`            |
| `PUBLIC_DISCLOSE_COLLECTIONS`                     | `false`                  |
| `WEB_REVALIDATE_SECRET`                           | unset                    |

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
* Back up before every deploy that contains new migrations:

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
   * `https://nppdhanaura.com/` → citizen site 200
   * `https://nppdhanaura.com/api/v1/health` → JSON `success: true` (web → api rewrite, the same
     path the Atom callback uses)
   * `https://portal.npdhanaura.in/login` → department login, sign in, dashboard loads
   * `https://portal.npdhanaura.in/api/v1/health` → JSON via portal BFF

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
