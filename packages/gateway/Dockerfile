# syntax=docker/dockerfile:1
# Wheelhouse Cloud gateway. Database migrations run at startup.
# The base image is pinned by digest; docs/release.md describes updating it.
ARG NODE_IMAGE=node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
ARG WHC_INCLUDE_MANAGED_SITE=0
RUN --mount=type=bind,source=.,target=/context \
    mkdir -p /overlay && \
    if [ "$WHC_INCLUDE_MANAGED_SITE" != 1 ]; then rm -rf src/private; fi \
    && npx tsc -p tsconfig.json \
    && if [ "$WHC_INCLUDE_MANAGED_SITE" = 1 ]; then \
         mkdir -p /overlay/dist /overlay/private/fleetyard \
         && mv dist/private /overlay/dist/ \
         && cp -a /context/private/fleetyard/assets /overlay/private/fleetyard/; \
       fi \
    && node dist/hosted/upgrade.js --fingerprint --root /app > /app/.gateway-artifact.sha256 \
    && cp /app/.gateway-artifact.sha256 /app/whc-connector.fingerprint \
    && tar -czf /app/whc-connector.tgz -C /app .gateway-artifact.sha256 dist package.json package-lock.json

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM ${NODE_IMAGE}
# The exact source this image is built from: /source redirects to it (AGPL-3.0 section 13).
ARG WHC_SOURCE_URL=
ARG WHC_SOURCE_REVISION=
LABEL org.opencontainers.image.title="Wheelhouse Gateway" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="${WHC_SOURCE_URL}" \
      org.opencontainers.image.revision="${WHC_SOURCE_REVISION}"
# OpenSSL signs native mTLS client certificates (docs/protocol.md section 11.5).
RUN apk add --no-cache openssl
WORKDIR /app
ENV NODE_ENV=production PORT=3000 WHC_SOURCE_URL=${WHC_SOURCE_URL}
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/whc-connector.tgz ./whc-connector.tgz
COPY --from=build /app/whc-connector.fingerprint ./whc-connector.fingerprint
COPY static ./static
COPY --from=build /overlay/ ./
COPY package.json LICENSE THIRD_PARTY_NOTICES.txt ./
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
