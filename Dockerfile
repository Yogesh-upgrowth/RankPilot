# RankPilot for an always-on host (Render, Railway, Fly.io, a VM).
#   web:    docker run -p 3000:3000 --env-file .env rankpilot             (API + UI, ticks every minute)
#   worker: docker run --env-file .env rankpilot node dist/worker.js     (no port: the tick and the job queue only)
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
RUN groupadd --system app && useradd --system --gid app --home /app app
COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist ./dist
COPY --chown=app:app package.json ./
COPY --chown=app:app public ./public
COPY --chown=app:app docs/seo ./docs/seo
USER app
EXPOSE 3000
CMD ["node", "dist/server.js"]
