# The whole product in one image: the office server, which also serves the built client. See docs/deploy.md.
FROM node:24-bookworm-slim AS manifests
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/

FROM manifests AS client
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json tsconfig.json ./
COPY packages/shared packages/shared
COPY apps/client apps/client
RUN npm run build --workspace @vo/client

# Only what the server needs to run: no build tools, no client packages.
FROM manifests AS server
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace @vo/server

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    CLIENT_DIR=apps/client/dist \
    MAP_PATH=/app/apps/client/dist/assets/map/map.json
COPY --from=server /app ./
COPY packages/shared packages/shared
COPY packages/db packages/db
COPY apps/server/src apps/server/src
COPY --from=client /app/apps/client/dist apps/client/dist
USER node
EXPOSE 8080
# Node runs the TypeScript files directly. It is process 1 and handles SIGTERM itself (src/index.ts).
CMD ["node", "apps/server/src/index.ts"]
