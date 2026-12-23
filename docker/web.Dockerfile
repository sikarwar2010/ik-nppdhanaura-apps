FROM node:22-alpine AS base
RUN apk add --no-cache libc6-compat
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
RUN turbo prune web --docker

FROM base AS installer
# Baked into the /api/* rewrite (routes-manifest) at build time; the Atom
# server-to-server callback reaches Nest through this rewrite.
ARG API_INTERNAL_URL=http://nppdhanaura-api:4000
ENV API_INTERNAL_URL=$API_INTERNAL_URL
# Public origin for canonical URLs, sitemap.xml and robots.txt (generated at build).
ARG SITE_URL=https://nppdhanaura.com
ENV SITE_URL=$SITE_URL
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN --mount=type=cache,id=nppdhanaura-pnpm-store,target=/var/cache/pnpm,sharing=locked \
    pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
# Workspace packages export dist/ only; .dockerignore excludes **/dist.
RUN pnpm --filter @workspace/types build
RUN pnpm --filter @workspace/api-client build
# Fonts are self-hosted WOFF2 files under apps/web/app/fonts.
# The Next.js build must not contact fonts.googleapis.com / fonts.gstatic.com.
# NFT copies @swc/helpers but omits esm/; Next 16 requires those files at runtime.
RUN pnpm --filter web build \
  && src="$(find /app/node_modules/.pnpm -type d -path '*/@swc+helpers@*/node_modules/@swc/helpers' | head -n 1)" \
  && dest="$(find /app/apps/web/.next/standalone -type d -path '*/@swc+helpers@*/node_modules/@swc/helpers' | head -n 1)" \
  && test -n "$src" && test -d "$src/esm" && test -n "$dest" \
  && cp -a "$src/." "$dest/"

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3001
ENV API_INTERNAL_URL=http://nppdhanaura-api:4000
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs
COPY --from=installer --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=installer --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=installer --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
USER nextjs
EXPOSE 3001
CMD ["node", "apps/web/server.js"]
