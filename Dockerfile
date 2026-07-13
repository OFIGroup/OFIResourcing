# ---- Build frontend ----
FROM node:20-bookworm-slim AS web
WORKDIR /web
COPY web/package.json ./
RUN npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- Server runtime ----
FROM node:20-bookworm-slim AS server
# build tools for native modules (better-sqlite3)
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server/ ./
# built frontend served as static
COPY --from=web /web/dist ./public

ENV NODE_ENV=production
ENV PORT=4000
ENV DATA_DIR=/data
VOLUME /data
EXPOSE 4000
CMD ["node", "src/index.js"]
