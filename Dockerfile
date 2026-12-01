FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json yarn.lock ./
COPY scripts/patch-query-string.mjs ./scripts/
RUN yarn install --frozen-lockfile --non-interactive
COPY app.json tsconfig.json ./
COPY src ./src
COPY assets ./assets
COPY public ./public
ARG EXPO_PUBLIC_TRADER_API_BASE_URL
ENV EXPO_PUBLIC_TRADER_API_BASE_URL=${EXPO_PUBLIC_TRADER_API_BASE_URL}
RUN node --input-type=module -e 'const url = new URL(process.env.EXPO_PUBLIC_TRADER_API_BASE_URL); if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Supply the public HTTPS Trader API URL as a build argument");'
RUN yarn export:web

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=8080 WEB_HOST=0.0.0.0
COPY --from=build --chown=node:node /app/output/mobile-preview ./output/mobile-preview
COPY --chown=node:node scripts/web-server.mjs ./scripts/web-server.mjs
USER node
EXPOSE 8080
CMD ["node", "scripts/web-server.mjs"]
