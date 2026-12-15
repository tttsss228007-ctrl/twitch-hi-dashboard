# syntax=docker/dockerfile:1

# Code and build artifacts live in /usr/src/app, NOT in /app: on Bothost /app is
# bind-mounted from the Git checkout at runtime (and hides image files placed there),
# while /app/data is the persistent data volume.
# ── build: install all dependencies and build the frontend ────────────────────
FROM node:24-bookworm-slim AS build
WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

# ── runtime: server serves API + built SPA from /usr/src/app/apps/web/dist ────
FROM node:24-bookworm-slim AS runtime
WORKDIR /usr/src/app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/app/data \
    WEB_DIST=/usr/src/app/apps/web/dist

COPY --from=build /usr/src/app /usr/src/app
RUN mkdir -p /app/data && chmod 777 /app/data

EXPOSE 3000
VOLUME ["/app/data"]

# The data directory may be a bind mount with host ownership, so make sure it is
# writable before starting the server.
CMD ["sh", "-c", "mkdir -p /app/data 2>/dev/null || true; chmod 777 /app/data 2>/dev/null || true; exec npm start"]
