FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json yarn.lock ./
COPY scripts/patch-query-string.mjs ./scripts/
RUN yarn install --frozen-lockfile --non-interactive --production=true
COPY server ./server
ENV NODE_ENV=production TRADER_API_HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node", "server/index.mjs"]
