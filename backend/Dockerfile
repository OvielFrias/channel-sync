FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN DATABASE_URL=file:/tmp/build.db node node_modules/prisma/build/index.js generate \
    && npm run build

FROM node:24-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0700 /data
WORKDIR /app
# Prisma CLI is a dev dependency today but is required for startup migrations.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist ./dist
COPY --from=build /app/generated/*.so.node ./dist/generated/
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./prisma.config.ts
COPY --from=build /app/scripts/production-init.mjs /app/scripts/production-healthcheck.mjs /app/scripts/production-backup.mjs /app/scripts/docker-prod-entrypoint.sh ./scripts/
ENV NODE_ENV=production PORT=4000 SHOPIFY_OAUTH_PORT=4001 DATABASE_URL=file:/data/channel-sync.db
USER node
EXPOSE 4000 4001
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD ["node", "scripts/production-healthcheck.mjs"]
CMD ["sh", "scripts/docker-prod-entrypoint.sh"]
