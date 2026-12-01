# =========================
# Build
# =========================
FROM node:22-slim AS build

WORKDIR /app

# Copy workspace manifests first for better layer caching
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json

RUN npm ci

# Copy source
COPY . .

# Build server and web
RUN npm run build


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

ENV DOWNLOAD_DIR=/app/downloads \
    DATA_DIR=/app/data \
    PROVIDER_DIR=/app/providers \
    SERVE_STATIC=true \
    WEB_HOST=0.0.0.0 \
    WEB_PORT=5000 \
    MAX_RUNNING_TASKS=2

WORKDIR /app

# Copy production dependency manifests
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json

# Install runtime dependencies only
RUN npm ci --omit=dev

# Download Playwright Chromium at build time so the container needs no network
# at runtime. Headless shell is skipped: the app launches the full Chromium
# via channel: 'chromium' (real Chrome behaviour for the scraped sites).
RUN npx playwright install --with-deps chromium --no-shell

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

CMD ["npm", "run", "start:server"]