# Ever Gauzy MCP AUTH

# Variables
ARG MCP_AUTH_PORT=3003
ARG MCP_AUTH_BASE_URL
ARG MCP_AUTH_SESSION_SECRET
ARG MCP_AUTH_JWT_ISSUER
ARG MCP_AUTH_JWT_AUDIENCE
ARG REDIS_ENABLED
ARG REDIS_URL
ARG REDIS_HOST
ARG REDIS_PASSWORD
ARG REDIS_PORT
ARG REDIS_USER
ARG REDIS_TLS

# Database Configuration (same as Gauzy API)
ARG DB_URI
ARG DB_HOST
ARG DB_NAME
ARG DB_PORT
ARG DB_USER
ARG DB_PASS
ARG DB_TYPE
ARG DB_SSL_MODE
ARG DB_CA_CERT
ARG DB_POOL_SIZE
ARG DB_POOL_SIZE_KNEX
ARG DB_CONNECTION_TIMEOUT
ARG DB_IDLE_TIMEOUT
ARG DB_SLOW_QUERY_LOGGING_TIMEOUT
ARG DB_LOGGING
ARG DB_ORM
ARG DB_SYNCHRONIZE

ARG MCP_TRUSTED_PROXIES
ARG NX_BRANCH


FROM node:26.12.1-alpine3.24 AS dependencies

LABEL maintainer="ever@ever.co"
LABEL org.opencontainers.image.source="https://github.com/ever-co/gauzy"

# Global npm installs (here and in the proddependencies stage) go through the internal Verdaccio
# cache when VERDACCIO_REGISTRY is set and its /-/ping answers - the same probe as the yarn
# install further down - and through the public npm registry otherwise, exactly as before (forks,
# external runners, builds without the build-arg). These are public packages Verdaccio proxies,
# so no token is involved and nothing secret reaches a layer. The fetch-retry flags make a
# transient ETIMEDOUT on a saturated WAN retry instead of failing the image. In each such RUN,
# "$@" holds those flags plus `--registry <cache>` when the probe succeeded.
ARG VERDACCIO_REGISTRY=""
RUN set -- --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    set -- "$@" --registry "$VERDACCIO_REGISTRY"; \
    fi && \
    apk add --no-cache python3 python3-dev py3-pip py3-setuptools build-base gcc g++ make autoconf automake git \
    && npm install --quiet node-gyp@10.2.0 -g "$@" \
    && npm install yarn -g --force "$@" \
    && npm install --quiet ts-node@10.9.2 -g "$@"

RUN mkdir /srv/gauzy-mcp-auth && chown -R node:node /srv/gauzy-mcp-auth

USER node:node

WORKDIR /srv/gauzy-mcp-auth

COPY --chown=node:node apps/mcp-auth/package.json ./apps/mcp-auth/
COPY --chown=node:node packages/auth/package.json ./packages/auth/
COPY --chown=node:node packages/common/package.json ./packages/common/
COPY --chown=node:node packages/config/package.json ./packages/config/
COPY --chown=node:node packages/constants/package.json ./packages/constants/
COPY --chown=node:node packages/contracts/package.json ./packages/contracts/
COPY --chown=node:node packages/core/package.json ./packages/core/
COPY --chown=node:node packages/plugin/package.json ./packages/plugin/
COPY --chown=node:node packages/utils/package.json ./packages/utils/
COPY --chown=node:node packages/scheduler/package.json ./packages/scheduler/
COPY --chown=node:node lerna.json package.json yarn.lock ./
# Vendored packages the lockfile resolves from file: (vendor/nebular/README.md)
COPY --chown=node:node vendor ./vendor
COPY --chown=node:node .scripts/postinstall.js ./.scripts/

# Copy patch-package patches so `yarn postinstall.manual` (patch-package) can apply them.
# Without this, patch-package prints "No patch files found" and the typeorm v1 compat patch is
# never applied. (typeorm is installed here because packages/core/package.json is copied above.)
COPY --chown=node:node patches ./patches

# VERDACCIO_TOKEN arrives as a BuildKit secret, never as an ARG: a build-arg is recorded in the
# image config blob, so `docker history` on this PUBLIC package exposed it. Registry rewrite,
# install and .npmrc/.yarnrc cleanup all happen in ONE RUN so the credential never persists in a
# layer either - a later `rm` only whiteouts it. Same shape as .deploy/api/Dockerfile.
ARG VERDACCIO_REGISTRY=""
RUN --mount=type=secret,id=VERDACCIO_TOKEN,uid=1000 \
    VERDACCIO_TOKEN="$(cat /run/secrets/VERDACCIO_TOKEN 2>/dev/null || true)" && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    echo "registry=${VERDACCIO_REGISTRY}" >> .npmrc && \
    echo "registry \"${VERDACCIO_REGISTRY}\"" >> .yarnrc && \
    sed -i "s|https://registry.yarnpkg.com|${VERDACCIO_REGISTRY%/}|g" yarn.lock && \
    sed -i "s|https://registry.npmjs.org|${VERDACCIO_REGISTRY%/}|g" yarn.lock; \
    elif [ -n "$VERDACCIO_TOKEN" ]; then \
    echo "Internal Verdaccio VIP not in use (VERDACCIO_REGISTRY unset, or its probe failed) - installing through the public packages.ever.co route, which is known to truncate large tarballs mid-stream." && \
    echo "//packages.ever.co/:_authToken=${VERDACCIO_TOKEN}" >> .npmrc && \
    echo "registry=https://packages.ever.co/" >> .npmrc && \
    echo "always-auth=true" >> .npmrc && \
    echo 'registry "https://packages.ever.co/"' >> .yarnrc && \
    sed -i 's|https://registry.yarnpkg.com|https://packages.ever.co|g' yarn.lock && \
    sed -i 's|https://registry.npmjs.org|https://packages.ever.co|g' yarn.lock; \
    fi && \
    yarn install --network-timeout 1000000 --network-concurrency 4 --frozen-lockfile --ignore-scripts && \
    yarn postinstall.manual && \
    yarn cache clean && \
    rm -f .npmrc .yarnrc

COPY --chown=node:node apps/mcp-auth ./apps/mcp-auth
COPY --chown=node:node packages/auth ./packages/auth/
COPY --chown=node:node packages/common ./packages/common/
COPY --chown=node:node packages/config ./packages/config/
COPY --chown=node:node packages/constants ./packages/constants/
COPY --chown=node:node packages/contracts ./packages/contracts/
COPY --chown=node:node packages/core ./packages/core/
COPY --chown=node:node packages/plugin ./packages/plugin/
COPY --chown=node:node packages/utils ./packages/utils/
COPY --chown=node:node packages/scheduler ./packages/scheduler/

# BUILD
FROM dependencies AS build

WORKDIR /srv/gauzy-mcp-auth

# Copy the node_modules from the dependencies stage
COPY --chown=node:node tsconfig.base.json tsconfig.json ./
COPY --chown=node:node nx.json lerna.json ./

ARG NODE_OPTIONS
ARG NX_BRANCH

# Enable NX Cloud caching for faster builds
ENV NX_NO_CLOUD=true
ENV NX_BRANCH=${NX_BRANCH}
ENV CI=true

ENV NODE_OPTIONS=${NODE_OPTIONS:-"--max-old-space-size=30000"}
ENV NODE_ENV=production
ENV IS_DOCKER=true

RUN rm -rf /srv/gauzy-mcp-auth/dist

# NX_CLOUD_ACCESS_TOKEN is an optional build secret (inert while NX_NO_CLOUD=true).
RUN --mount=type=secret,id=NX_CLOUD_ACCESS_TOKEN,uid=1000 \
    export NX_CLOUD_ACCESS_TOKEN="$(cat /run/secrets/NX_CLOUD_ACCESS_TOKEN 2>/dev/null || true)" && \
    yarn build:mcp-auth:prod

# Only prod dependencies
FROM node:26.12.1-alpine3.24 AS proddependencies

# Global npm installs: internal Verdaccio cache when reachable + fetch retries (see the
# dependencies stage).
ARG VERDACCIO_REGISTRY=""
RUN set -- --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    set -- "$@" --registry "$VERDACCIO_REGISTRY"; \
    fi && \
    apk add --no-cache python3 python3-dev py3-pip py3-setuptools build-base gcc g++ make autoconf automake git \
    && npm install --quiet node-gyp@10.2.0 -g "$@" \
    && npm install yarn -g --force "$@" \
    && npm install --quiet ts-node@10.9.2 -g "$@"

# Create working directory with correct ownership so node user can create symlinks
RUN mkdir -p /srv/gauzy-mcp-auth && chown node:node /srv/gauzy-mcp-auth

USER node:node

WORKDIR /srv/gauzy-mcp-auth

COPY --chown=node:node --from=build /srv/gauzy-mcp-auth/dist .

# Create dist -> . symlink so ../../../dist/ paths in package.json resolve correctly in Docker
RUN ln -s . dist

COPY --chown=node:node lerna.json package.json yarn.lock ./
# Vendored packages the lockfile resolves from file: (vendor/nebular/README.md)
COPY --chown=node:node vendor ./vendor
COPY --chown=node:node .scripts/postinstall.js ./.scripts/

# Copy patch-package patches so `yarn postinstall.manual` (patch-package) can apply them
# (see note in the dependencies stage above).
COPY --chown=node:node patches ./patches

# VERDACCIO_TOKEN arrives as a BuildKit secret, never as an ARG: a build-arg is recorded in the
# image config blob, so `docker history` on this PUBLIC package exposed it. Registry rewrite,
# install and .npmrc/.yarnrc cleanup all happen in ONE RUN so the credential never persists in a
# layer either - a later `rm` only whiteouts it. Same shape as .deploy/api/Dockerfile.
ARG VERDACCIO_REGISTRY=""
RUN --mount=type=secret,id=VERDACCIO_TOKEN,uid=1000 \
    VERDACCIO_TOKEN="$(cat /run/secrets/VERDACCIO_TOKEN 2>/dev/null || true)" && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    echo "registry=${VERDACCIO_REGISTRY}" >> .npmrc && \
    echo "registry \"${VERDACCIO_REGISTRY}\"" >> .yarnrc && \
    sed -i "s|https://registry.yarnpkg.com|${VERDACCIO_REGISTRY%/}|g" yarn.lock && \
    sed -i "s|https://registry.npmjs.org|${VERDACCIO_REGISTRY%/}|g" yarn.lock; \
    elif [ -n "$VERDACCIO_TOKEN" ]; then \
    echo "Internal Verdaccio VIP not in use (VERDACCIO_REGISTRY unset, or its probe failed) - installing through the public packages.ever.co route, which is known to truncate large tarballs mid-stream." && \
    echo "//packages.ever.co/:_authToken=${VERDACCIO_TOKEN}" >> .npmrc && \
    echo "registry=https://packages.ever.co/" >> .npmrc && \
    echo "always-auth=true" >> .npmrc && \
    echo 'registry "https://packages.ever.co/"' >> .yarnrc && \
    sed -i 's|https://registry.yarnpkg.com|https://packages.ever.co|g' yarn.lock && \
    sed -i 's|https://registry.npmjs.org|https://packages.ever.co|g' yarn.lock; \
    fi && \
    yarn install --network-timeout 1000000 --network-concurrency 4 --frozen-lockfile --ignore-scripts --production && \
    yarn postinstall.manual && \
    yarn cache clean && \
    rm -f .npmrc .yarnrc

# PROD
FROM proddependencies AS production

WORKDIR /srv/gauzy-mcp-auth

RUN yarn cache clean

# Variables
ENV MCP_AUTH_PORT=${MCP_AUTH_PORT:-3003}
ENV MCP_AUTH_BASE_URL=${MCP_AUTH_BASE_URL}
ENV MCP_AUTH_SESSION_SECRET=${MCP_AUTH_SESSION_SECRET}
ENV MCP_AUTH_JWT_ISSUER=${MCP_AUTH_JWT_ISSUER}
ENV MCP_AUTH_JWT_AUDIENCE=${MCP_AUTH_JWT_AUDIENCE}

# Redis Configuration
ENV REDIS_ENABLED=${REDIS_ENABLED}
ENV REDIS_URL=${REDIS_URL}
ENV REDIS_HOST=${REDIS_HOST}
ENV REDIS_PASSWORD=${REDIS_PASSWORD}
ENV REDIS_PORT=${REDIS_PORT}
ENV REDIS_USER=${REDIS_USER}
ENV REDIS_TLS=${REDIS_TLS:-false}

# Database Configuration (same as Gauzy API)
ENV DB_URI=${DB_URI}
ENV DB_HOST=${DB_HOST:-db}
ENV DB_NAME=${DB_NAME:-postgres}
ENV DB_PORT=${DB_PORT:-5432}
ENV DB_USER=${DB_USER}
ENV DB_PASS=${DB_PASS}
ENV DB_TYPE=${DB_TYPE:-better-sqlite3}
ENV DB_SSL_MODE=${DB_SSL_MODE}
ENV DB_CA_CERT=${DB_CA_CERT}
ENV DB_POOL_SIZE=${DB_POOL_SIZE}
ENV DB_POOL_SIZE_KNEX=${DB_POOL_SIZE_KNEX}
ENV DB_CONNECTION_TIMEOUT=${DB_CONNECTION_TIMEOUT}
ENV DB_IDLE_TIMEOUT=${DB_IDLE_TIMEOUT}
ENV DB_SLOW_QUERY_LOGGING_TIMEOUT=${DB_SLOW_QUERY_LOGGING_TIMEOUT}
ENV DB_LOGGING=${DB_LOGGING}
ENV DB_ORM=${DB_ORM:-typeorm}
ENV DB_SYNCHRONIZE=${DB_SYNCHRONIZE:-false}

# Proxy Configuration
ENV MCP_TRUSTED_PROXIES=${MCP_TRUSTED_PROXIES}

EXPOSE ${MCP_AUTH_PORT}

CMD ["node", "apps/mcp-auth/src/main.js"]
