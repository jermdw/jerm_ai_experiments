# Family dashboard: wesbos/photo-frame-dashboard + a live-data layer + a small API, in one image.

# ---- 1. Build the dashboard from a pinned upstream commit, with web/ applied on top
FROM node:22-slim AS web
ARG UPSTREAM_REPO=https://github.com/wesbos/photo-frame-dashboard.git
# Upstream main as of 2026-11-16. Change it on purpose: prepare-upstream.sh stops the build if a
# line it edits has moved, and test/e2e.cjs checks the result.
ARG UPSTREAM_REF=346b712b8f3c42e7407baae3c620116ebae9c85e
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init -q upstream && cd upstream \
 && git remote add origin "$UPSTREAM_REPO" \
 && git fetch -q --depth 1 origin "$UPSTREAM_REF" \
 && git checkout -q FETCH_HEAD
COPY web/ /web/
RUN sh /web/prepare-upstream.sh /src/upstream/dashboard
WORKDIR /src/upstream/dashboard
RUN npm ci --no-audit --no-fund && npx vite build

# ---- 2. API server
FROM node:22-slim
ENV NODE_ENV=production PORT=8080 PUBLIC_DIR=/app/public CONFIG_PATH=/config/config.json DATA_DIR=/data CACHE_DIR=/data/cache
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server/ ./
COPY --from=web /src/upstream/dashboard/dist /app/public
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
