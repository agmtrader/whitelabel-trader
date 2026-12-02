FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json yarn.lock ./
COPY scripts/patch-query-string.mjs ./scripts/
RUN yarn install --frozen-lockfile --non-interactive
COPY app.json tsconfig.json ./
COPY src ./src
COPY assets ./assets
COPY public ./public
ARG EXPO_PUBLIC_TRADER_API_BASE_URL=/api
ENV EXPO_PUBLIC_TRADER_API_BASE_URL=${EXPO_PUBLIC_TRADER_API_BASE_URL}
RUN node --input-type=module -e 'const value = process.env.EXPO_PUBLIC_TRADER_API_BASE_URL; if (value !== "/api") { const url = new URL(value); if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Supply /api or the public HTTPS Trader API URL"); }'
RUN yarn export:web

FROM node:24-bookworm-slim AS backend-deps
WORKDIR /app
COPY server/package.json ./package.json
COPY yarn.lock ./yarn.lock
RUN yarn install --frozen-lockfile --non-interactive --production=true

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=8080 TRADER_API_HOST=0.0.0.0 TRADER_WEB_ROOT=output/mobile-preview
COPY --from=backend-deps --chown=node:node /app/package.json ./package.json
COPY --from=backend-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/output/mobile-preview ./output/mobile-preview
COPY --chown=node:node server ./server
COPY --chown=node:node scripts/web-server.mjs ./scripts/web-server.mjs
USER node
EXPOSE 8080
CMD ["node", "server/index.mjs"]
