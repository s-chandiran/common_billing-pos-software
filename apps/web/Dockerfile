# Build context is the monorepo root.
FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/local-server/package.json apps/local-server/
COPY apps/web/package.json apps/web/
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/shared-validation/package.json packages/shared-validation/
COPY packages/shared-utils/package.json packages/shared-utils/
COPY packages/domain-core/package.json packages/domain-core/
COPY packages/domain-pharmacy/package.json packages/domain-pharmacy/

RUN --mount=type=cache,target=/root/.npm npm ci

COPY packages ./packages
COPY apps/web ./apps/web

ARG VITE_API_BASE_URL=/api
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL

RUN npm run build -w @retail-pos/shared-types \
  && npm run build -w @retail-pos/shared-validation \
  && npm run build -w @retail-pos/shared-utils \
  && npm run build -w @retail-pos/domain-core \
  && npm run build -w @retail-pos/web

FROM nginx:1.27-alpine AS runner
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
# NOT under conf.d/ — nginx's own nginx.conf globs `conf.d/*.conf`, and this file's bare
# `location` blocks are only valid nested inside a `server {}`, so a second automatic
# top-level include of it (on top of the explicit one in default.conf) fails to start.
COPY apps/web/nginx-common.conf /etc/nginx/nginx-common.conf
EXPOSE 80 443
HEALTHCHECK --interval=10s --timeout=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
