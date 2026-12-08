FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    bzip2 ca-certificates curl ffmpeg python3-venv \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY scripts/setup-studio.sh scripts/prepare-performance.py ./scripts/
RUN bash scripts/setup-studio.sh && mkdir runtime && chown node:node runtime
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY public ./public

ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 ENABLE_STUDIO=1 \
    AUTH_SECURE_COOKIE=1 AUTH_REQUIRE_VERIFIED_EMAIL=1 \
    DATABASE_PATH=/app/runtime/alter-stage.sqlite
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fsS "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "dist/server.js"]
