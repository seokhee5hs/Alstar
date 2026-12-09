FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    bzip2 ca-certificates curl ffmpeg libgomp1 python3-venv unzip \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chown=node:node scripts/setup-studio.sh scripts/setup-generators.sh scripts/prepare-performance.py ./scripts/
RUN bash scripts/setup-studio.sh \
    && chmod 0644 data/studio-model/model-tiny.h5 \
    && install -d -o node -g node -m 0700 runtime
COPY --chown=node:node scripts/judge_show.py scripts/generate-melody.py ./scripts/
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node public ./public

ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 ENABLE_STUDIO=1 \
    AUTH_SECURE_COOKIE=1 AUTH_REQUIRE_VERIFIED_EMAIL=1 \
    DATABASE_PATH=/app/runtime/alter-stage.sqlite
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fsS "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "dist/server.js"]
