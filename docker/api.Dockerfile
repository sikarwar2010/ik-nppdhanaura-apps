FROM node:22-alpine AS base
RUN apk add --no-cache libc6-compat openssl
RUN corepack enable && corepack prepare pnpm@11.25.0 --activate
# pnpm store lives on a BuildKit cache mount (RUN --mount below) so rebuilds
# reuse downloaded packages. Longer fetch timeout/retries keep cold builds on
# slow VPS links from failing on registry timeouts.
ENV pnpm_config_store_dir=/var/cache/pnpm \
    pnpm_config_fetch_timeout=300000 \
    pnpm_config_fetch_retries=5
WORKDIR /app

FROM base AS pruner
# Same turbo version as pnpm-lock.yaml.
RUN npm install --global turbo@2.11.3
COPY . .
RUN turbo prune api --docker

FROM base AS installer
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN --mount=type=cache,id=nppdhanaura-pnpm-store,target=/var/cache/pnpm,sharing=locked \
    pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
# Prisma 7 prisma.config.ts requires DATABASE_URL even for `generate`.
# This value is installer-only (runner starts FROM base) and is never used
# to connect; production DATABASE_URL is injected at container start.
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build?schema=public"
RUN pnpm --filter api prisma:generate
# @workspace/types exports dist/ only; .dockerignore excludes **/dist, so
# compile the workspace package before Nest typechecks those imports.
RUN pnpm --filter @workspace/types build
RUN pnpm --filter api build
# Include prisma CLI so migrate deploy works at container start.
# prisma is a production dependency so `pnpm deploy --legacy` copies it
# into /out for the runner image (pnpm 10+ needs --legacy unless
# inject-workspace-packages is enabled).
# Skip Prisma's install-time generate: deploy copies the schema after
# postinstall, which otherwise emits a client with no enums/models.
RUN --mount=type=cache,id=nppdhanaura-pnpm-store,target=/var/cache/pnpm,sharing=locked \
    PRISMA_SKIP_POSTINSTALL_GENERATE=1 pnpm --filter api deploy --legacy /out
RUN cd /out && npx prisma generate --schema=prisma/schema.prisma

# Test environment only (never the default target; BuildKit skips it for the
# production image). Same Chromium + fonts as the runner, so receipt / demand
# notice PDF tests render exactly as in production. Specs, test/ and fixtures/
# are excluded from the build context and are mounted at run time:
#   scripts/test-api-in-docker.sh
FROM installer AS test
RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates ttf-freefont font-noto \
 && if [ -x /usr/bin/chromium-browser ] && [ ! -x /usr/bin/chromium ]; then ln -sf /usr/bin/chromium-browser /usr/bin/chromium; fi
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
ENV CHROMIUM_PATH=/usr/bin/chromium
COPY apps/portal/public/branding/up-government-logo.png /app/assets/up-government-logo.png
ENV DEMAND_NOTICE_LOGO_PATH=/app/assets/up-government-logo.png
WORKDIR /app/apps/api

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ARG API_BUILD_ID=unknown
ENV API_BUILD_ID=$API_BUILD_ID
# Chromium + Devanagari fonts for Property Tax Demand Notice PDF (Playwright).
RUN apk add --no-cache \
      chromium \
      nss \
      freetype \
      harfbuzz \
      ca-certificates \
      ttf-freefont \
      font-noto
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
ENV CHROMIUM_PATH=/usr/bin/chromium
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nestjs
COPY --from=installer --chown=nestjs:nodejs /out .
# Ensure P3009 self-heal script is present even if pnpm deploy omits scripts/.
COPY --chown=nestjs:nodejs apps/api/scripts/resolve-failed-survey-property-type-migration.mjs /app/scripts/resolve-failed-survey-property-type-migration.mjs
COPY --chown=nestjs:nodejs apps/portal/public/branding/up-government-logo.png /app/assets/up-government-logo.png
ENV DEMAND_NOTICE_LOGO_PATH=/app/assets/up-government-logo.png
# Alpine chromium package may install as chromium or chromium-browser.
RUN if [ -x /usr/bin/chromium-browser ] && [ ! -x /usr/bin/chromium ]; then \
      ln -sf /usr/bin/chromium-browser /usr/bin/chromium; \
      fi
RUN mkdir -p /app/uploads && chown nestjs:nodejs /app/uploads
# Startup lifecycle (URL derivation, env validation, P3009 self-heal,
# migrate deploy, idempotent seed, exec Nest). See the script header.
COPY --chmod=0755 docker/api-entrypoint.sh /usr/local/bin/api-entrypoint.sh
USER nestjs
EXPOSE 4000
CMD ["/usr/local/bin/api-entrypoint.sh"]
