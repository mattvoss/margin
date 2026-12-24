# syntax=docker/dockerfile:1
# Margin — single-process TanStack Start image (Linux only).
# UI + /api/* served by Nitro node-server on :3000. Data lives in /data.

FROM node:26-bookworm-slim AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY . ./
# The TanStack Start Vite plugin regenerates src/routeTree.gen.ts during build.
RUN npm run build

FROM node:26-bookworm-slim AS run
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl ripgrep \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# Preinstall the DuckDB FTS extension for the runtime image's DuckDB version
# and platform. RAG indexing/search loads this extension to build and query BM25.
RUN node --input-type=module -e "import { DuckDBInstance } from '@duckdb/node-api'; const instance = await DuckDBInstance.create(':memory:'); const connection = await instance.connect(); try { await connection.run('INSTALL fts'); await connection.run('LOAD fts'); } finally { connection.disconnectSync(); instance.closeSync(); }"
COPY --from=build /build/.output ./.output
COPY prompts ./prompts
COPY sample-workspace ./sample-workspace
COPY docker/entry.sh ./entry.sh
RUN chmod +x ./entry.sh
ENV NODE_ENV=production \
    PORT=3000 \
    MARGIN_DATA_DIR=/data \
    MARGIN_PROMPTS_DIR=/data/prompts

# ============================================================
# OpenCode
# ============================================================
RUN npm install -g @opencode/cli

# ============================================================
# Pi      
# ============================================================
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent

VOLUME ["/data"]
EXPOSE 3000
ENTRYPOINT ["./entry.sh"]
