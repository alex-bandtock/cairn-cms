# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS base
WORKDIR /workspace
RUN npm install -g pnpm@12.21.0

FROM base AS builder
# 1. Copy workspace manifests first for optimal Docker layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/sdk/package.json ./packages/sdk/
COPY packages/cli/package.json ./packages/cli/
COPY apps/api/package.json ./apps/api/
COPY apps/studio/package.json ./apps/studio/
COPY examples/charity-starter/package.json ./examples/charity-starter/

# 2. Install only dependencies needed to build shared, api, and studio (musl ABI)
RUN pnpm install --frozen-lockfile \
  --filter @cairn-cms/api... \
  --filter @cairn-cms/studio...

# 3. Copy source files for shared, api, and studio
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/studio ./apps/studio

# 4. Build in topological order: shared -> api & studio
RUN pnpm --filter @cairn-cms/shared build \
  && pnpm --filter @cairn-cms/api build \
  && pnpm --filter @cairn-cms/studio build

# 5. Materialize lean production bundle for @cairn-cms/api + Admin Studio SPA
RUN pnpm --filter @cairn-cms/api --prod deploy /prod/api \
  && rm -rf \
    /prod/api/src \
    /prod/api/tests \
    /prod/api/data \
    /prod/api/uploads \
    /prod/api/.env* \
    /prod/api/tsconfig.json \
    /prod/api/vitest.config.ts \
    /prod/api/drizzle.config.ts \
    /prod/api/pnpm-lock.yaml \
    /prod/api/pnpm-workspace.yaml \
  && find /prod/api/dist -type f \( -name '*.map' -o -name '*.d.ts' \) -delete \
  && find /prod/api/node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete \
  && mkdir -p /prod/api/public \
  && cp -r /workspace/apps/studio/dist/. /prod/api/public/ \
  && find /prod/api/public -type f -name '*.map' -delete

FROM alpine:3.21 AS runtime
RUN apk add --no-cache nodejs tini \
  && addgroup -g 1000 -S node \
  && adduser -u 1000 -S node -G node

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    CAIRN_MODE=single-tenant \
    STORAGE_DRIVER=local \
    UPLOAD_DIR=/app/uploads \
    ADMIN_DIST_DIR=/app/public \
    AUTO_MIGRATE=true \
    INTERNAL_SCHEDULER_ENABLED=true \
    WEBHOOK_ALLOW_PRIVATE_URLS=false

COPY --from=builder /prod/api ./
RUN mkdir -p /app/uploads && chown node:node /app/uploads

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
