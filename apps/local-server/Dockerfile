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
COPY apps/local-server ./apps/local-server

RUN npm run build -w @retail-pos/shared-types \
  && npm run build -w @retail-pos/shared-validation \
  && npm run build -w @retail-pos/shared-utils \
  && npm run build -w @retail-pos/domain-core \
  && npm run build -w @retail-pos/domain-pharmacy \
  && npm run build -w @retail-pos/local-server \
  && mkdir -p apps/local-server/dist/infrastructure/database/migrations \
  && cp apps/local-server/src/infrastructure/database/migrations/*.sql \
     apps/local-server/dist/infrastructure/database/migrations/

FROM builder AS runner
WORKDIR /app/apps/local-server
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=40s --retries=10 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
