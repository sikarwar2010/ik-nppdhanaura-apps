# Nagar Panchayat Chhata Platform

Municipal survey, property-data, reporting, RBAC, and payment platform for **Nagar Panchayat Chhata, Mathura**.

## Stack

- `apps/portal` — Next.js staff portal
- `apps/api` — NestJS HTTP API (Prisma, Nest session auth + RBAC, BullMQ, local file storage, Atom NDPS)
- `apps/web` — Next.js citizen site
- `packages/ui` — shared shadcn/Base UI components
- `packages/types` / `packages/api-client` — shared types and fetch client

## Citizen website (Nagar Palika Parishad Dhanaura)

`apps/web` is the public bilingual (Hindi/English) website of Nagar Palika Parishad Dhanaura, District Amroha. Its content is migrated from nppdhanaura.com with provenance tracking. See [apps/web/README.md](apps/web/README.md) for setup, content editing, migration, tests and deployment, and [apps/web/docs/DELIVERY-REPORT.md](apps/web/docs/DELIVERY-REPORT.md) for what was delivered and what still needs office input.

```bash
pnpm dev:web                                         # http://localhost:3001
pnpm --filter web test                               # content + search unit tests
pnpm --filter web build && pnpm --filter web e2e     # Playwright + axe
```

## Quick start

```bash
# 1. Infra (Docker Desktop must be running on Windows)
pnpm docker:up
# Redis listens on 127.0.0.1:6380 (Compose maps host 6380 to container 6379).
# PowerShell: Test-NetConnection 127.0.0.1 -Port 6380

# 2. Env
cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/portal/.env.example apps/portal/.env
cp apps/web/.env.example apps/web/.env

# 3. DB
pnpm db:generate
pnpm --filter api prisma:migrate
pnpm db:seed

# 4. Dev (host processes; infra from step 1)
pnpm dev
# Or separately: pnpm dev:api / pnpm dev:portal / pnpm dev:web
```

Day-to-day local work uses **infra-only** Compose (`postgres` / `redis`) plus host `pnpm` watchers. If you previously ran the production-like app profile, stop those containers first so host ports stay free:

```bash
docker compose --profile app stop
docker compose up -d
```

`pnpm dev` and `pnpm dev:api` exit before Turbo if Postgres (`127.0.0.1:5433`) or Redis (`127.0.0.1:6380`) is down. Set `REDIS_URL=redis://127.0.0.1:6380` in `apps/api/.env`. A `localhost` host is forced to IPv4 so Windows Docker's IPv4 port publish is used. `pnpm dev:portal` and `pnpm dev:web` still start; the portal returns `API_UNAVAILABLE` (HTTP 502) until the API is listening on `127.0.0.1:4000`.

On Windows, stopping `pnpm`/`turbo` with Ctrl+C may show `Terminate batch job (Y/N)?` and exit code `1`. That prompt comes from cmd.exe when it stops the `.cmd` shims Turbo launched. It is not a TypeScript compile failure. `packages/types` and `packages/api-client` `dev` scripts are long-running `tsc --watch` tasks. Confirm health with `curl http://localhost:4000/api/v1/health` while the stack is running, not the stop exit code.

Local Docker ports (avoids clashes with other stacks like `api-survey-local`):

| Service  | Host port |
| -------- | --------- |
| Postgres | `5433`    |
| Redis    | `6380`    |

Default admin email (local seed, overridable): `SEED_ADMIN_EMAIL` in `apps/api/.env`. Password comes from `SEED_ADMIN_PASSWORD` in that same file — never from source code.

## Production (Dokploy)

Full runbook (root cause of the `No such image` failure, dashboard settings, env vars, data
protection, verification): [`docs/deployment/dokploy.md`](docs/deployment/dokploy.md).

Dokploy owns Traefik, TLS, and the Environment tab. Use `docker-compose.prod.yml` (no Caddy, no host ports).

1. Create a **Compose** service: Compose Type **Docker Compose** (not Stack), Compose Path `./docker-compose.prod.yml`, Command **empty**.
2. Advanced → enable **Isolated Deployments**. Never use *Fresh volumes* / *Delete volumes* (they run `down --volumes`).
3. Environment → paste `.env.production.example`, then set real hosts and secrets. Dokploy writes this as `.env`. Online payments default to **disabled**. If this deployment already takes NTT Atom payments, set `PAYMENT_PROVIDER=atom` before redeploying.
4. Domains (HTTPS / Let's Encrypt):

| Service  | Port   | Host                                                   |
| -------- | ------ | ------------------------------------------------------ |
| `web`    | `3001` | citizen site `nppdhanaura.in` (`PUBLIC_WEB_URL`)      |
| `portal` | `3000` | department portal `portal.nppdhanaura.in` (`PUBLIC_PORTAL_URL`) |

5. `api`, `portal`, `web` are built from this repo on every `up` (`image: nppdhanaura-<service>:${IMAGE_TAG:-latest}` + `pull_policy: build`), so Dokploy's image pruning or a *Start* without `--build` can no longer leave Compose without an image.
6. Internal API URL is `http://nppdhanaura-api:4000` (Compose alias on the `api` service). Do not use `http://api:4000`: Dokploy Traefik attaches a shared network, and Docker merges A records for the short name `api` with any other stack that also has a service named `api`.
7. Staff auth: portal BFF proxies `/api/v1/auth/*` to Nest; session cookie `nppdhanaura_session` (HttpOnly, SameSite=Lax, Secure on HTTPS). Active sessions live in Redis; PostgreSQL stores durable session metadata.
8. Do not map domains to Postgres or Redis. Do not set `container_name` in production Compose.

## Production (Hostinger VPS)

Runbook: [`docs/deployment/hostinger.md`](docs/deployment/hostinger.md). Compose file `docker-compose.hostinger.yml`, env template `.env.hostinger.example`.

- **Pull-only.** Hostinger Docker Manager does not build images. GitHub Actions (`.github/workflows/release-images.yml`) builds `api`/`portal`/`web` and publishes them to `ghcr.io/sikarwar2010/nppdhanaura-*` with immutable `sha-<7>` tags (linux/amd64). `IMAGE_TAG=sha-…` is **required** (no silent `latest`); make the GHCR packages public (or `docker login ghcr.io` on the VPS).
- Secrets must reach Compose **interpolation**: Docker Manager Environment panel, or a root-only `.env.hostinger` passed with `--env-file`. A GitHub URL alone cannot supply them. Missing values stop the deploy with `<VAR> is required`.
- Official `caddy:2-alpine` edge proxy (ports 80/443, automatic Let's Encrypt) for `nppdhanaura.in` → web and `portal.nppdhanaura.in` → portal. Postgres/Redis sit on an internal network.
- **Online payments are disabled** (`PAYMENT_PROVIDER: disabled` is fixed in the Hostinger compose file): no NTT Atom variables are read or needed, citizens are told to pay at the office, and payment initiation and gateway callbacks are refused. Offline collection is unaffected. Activation steps: runbook, section 6.
- Volumes have fixed names `nppdhanaura_prod_*`. Never `docker compose down -v`.

```bash
node scripts/deploy-preflight.mjs --env-file .env.hostinger
C="docker compose --env-file .env.hostinger -f docker-compose.hostinger.yml"
$C pull && $C up -d --no-build
```

Full local Docker (same architecture as production):

```bash
docker compose --profile app up --build
```

`DATABASE_URL` / `REDIS_URL` are set in Compose from `POSTGRES_*` and `REDIS_PASSWORD`. Do not point them at `localhost`. Survey imports and attachments are stored on the `nppdhanaura_uploads` volume (`STORAGE_DIR=/app/uploads`).

On each API container start: **migrations** then **idempotent Super Admin seed** then the Nest process. Set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in Dokploy Environment (required in production). The seed uses that same `DATABASE_URL`.

## Commands

| What                                     | Command                                              |
| ---------------------------------------- | ---------------------------------------------------- |
| Infra only (Postgres 5433, Redis 6380)   | `docker compose up -d`                               |
| Check local app ports free               | `pnpm dev:check-ports`                               |
| All local apps (API + portal + web)      | `pnpm dev`                                           |
| Local API                                | `pnpm dev:api`                                       |
| Local portal                             | `pnpm dev:portal`                                    |
| Local citizen web                        | `pnpm dev:web`                                       |
| Stop Docker app profile (free 3000/4000) | `docker compose --profile app stop`                  |
| Generate Prisma client                   | `pnpm db:generate`                                   |
| Dev migrations                           | `pnpm db:migrate`                                    |
| Production migrations                    | `pnpm --filter api prisma:deploy`                    |
| Seed Super Admin                         | `pnpm db:seed`                                       |
| Production-like local stack              | `docker compose --profile app up --build`            |
| Production compose config check          | `pnpm docker:prod:config`                            |
| Deployment preflight (Hostinger)         | `node scripts/deploy-preflight.mjs --env-file .env.hostinger` |
| Health                                   | `curl http://localhost:4000/api/v1/health`           |
| Readiness                                | `curl http://localhost:4000/api/v1/health/ready`     |
| Unauthenticated session                  | `curl -i http://localhost:4000/api/v1/auth/me` (401) |
| API tests in Docker (prod Chromium)      | `sh scripts/test-api-in-docker.sh` (`--e2e` needs a disposable `COLLECTIONS_IT_DATABASE_URL`) |

Production deploys must run **one** API replica (or many replicas of the **same** image sharing Redis + Postgres). Do not leave an old `api` container on the same Docker network during a rolling update — Compose DNS `api` round-robins every task with that name, including stale ones.

## Fixtures

- Survey Excel: `fixtures/survey/` (copied from source; originals never modified)
- Payment docs: `docs/payments/`
