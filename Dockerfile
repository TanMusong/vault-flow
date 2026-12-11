# =========================
# Build
# =========================
FROM node:22-slim AS build

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

# Copy workspace manifests first for better layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
COPY desktop/package.json ./desktop/package.json
COPY desktop/scripts ./desktop/scripts

# The desktop shell's postinstall downloads Electron; the image never runs it.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

RUN pnpm install --frozen-lockfile

# Copy source
COPY . .

# Build server, web and desktop
RUN pnpm build


# =========================
# Runtime
# =========================
FROM node:22-slim

# CJK fonts for page rendering. Chromium itself is NOT installed via apt:
# the runtime uses Playwright's bundled full Chromium, downloaded below.
RUN apt-get update && apt-get install -y \
    fonts-wqy-zenhei \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# All three path variables are baked in so a bare `docker run` boots straight
# into the app with no first-run wizard; compose (or run flags) can still
# override them and should keep volume mounts in sync when doing so.
ENV SERVE_STATIC=true \
    WEB_HOST=0.0.0.0 \
    WEB_PORT=5000 \
    MAX_RUNNING_TASKS=2 \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    DATA_DIR=/app/data \
    DOWNLOAD_DIR=/app/downloads \
    PROVIDER_DIR=/app/providers

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

# Copy production dependency manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
COPY desktop/package.json ./desktop/package.json
COPY desktop/scripts ./desktop/scripts

# Install runtime dependencies only
RUN pnpm install --prod --frozen-lockfile

# Download Playwright Chromium at build time so the container needs no network
# at runtime. Headless shell is skipped: the app launches the full Chromium
# via channel: 'chromium' (real Chrome behaviour for the scraped sites).
RUN pnpm --filter @vault-flow/server exec playwright install --with-deps chromium --no-shell

# Copy built application
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/providers ./server/providers
COPY --from=build /app/web/dist ./web/dist

# Runtime data directories
RUN mkdir -p \
    /app/downloads \
    /app/data \
    /app/providers

EXPOSE 5000

CMD ["node", "server/dist/main.js"]
