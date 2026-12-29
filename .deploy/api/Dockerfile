# Ever Gauzy Platform API (Core)
#
# Requires BuildKit (Docker 23+/buildx): uses RUN --mount stage bind mounts and build
# secrets so the multi-GB node_modules trees never land in persisted layers (issue #9791).
#
# Build args consumed: NODE_ENV, DEMO, NODE_OPTIONS, NX_BRANCH (build stage only).
# Optional build SECRETS (never pass these as build args — they would be embedded in
# layers and trigger buildx SecretsUsedInArgOrEnv warnings):
#   VERDACCIO_TOKEN       — auth for the packages.ever.co private registry
#   NX_CLOUD_ACCESS_TOKEN — Nx Cloud (currently inert: NX_NO_CLOUD=true below)
# e.g. docker buildx build --secret id=VERDACCIO_TOKEN,env=VERDACCIO_TOKEN ...
#      or the `secrets:` input of docker/build-push-action.
#
# Runtime configuration (DB credentials, JWT secrets, integrations, ...) comes from the
# orchestrator environment (k8s manifests / docker-compose env_file) — it is deliberately
# NOT declared here. Only neutral literal defaults are baked into the image below.
#
# NOTE: every new @gauzy workspace package must be added in THREE places in this file
# (and mirrored in the worker/webapp Dockerfiles): the dependencies stage COPY, the
# prod-dependencies stage COPY, and the production stage per-package node_modules copy.

FROM node:26.12.1-alpine3.24 AS dependencies

LABEL maintainer="ever@ever.co"
LABEL org.opencontainers.image.source="https://github.com/ever-co/gauzy"

ENV CI=true

# We need to set to "development", because we are using "yarn install" below to setup
# devDependencies even for production builds!
ENV NODE_ENV=development

# Set Python interpreter for `node-gyp` to use
ENV PYTHON=/usr/bin/python

# Global npm installs (here and in every later stage that has one) go through the internal
# Verdaccio cache when VERDACCIO_REGISTRY is set and its /-/ping answers - the same probe as the
# yarn install further down - and through the public npm registry otherwise, exactly as before
# (forks, external runners, builds without the build-arg). These are public packages Verdaccio
# proxies, so no token is involved and nothing secret reaches a layer. The fetch-retry flags make
# a transient ETIMEDOUT on a saturated WAN retry instead of failing the image. In each such RUN,
# "$@" holds those flags plus `--registry <cache>` when the probe succeeded.
ARG VERDACCIO_REGISTRY=""

RUN set -- --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    set -- "$@" --registry "$VERDACCIO_REGISTRY"; \
    fi && \
    apk --update add bash && npm i -g npm@9 "$@" \
    && apk add --no-cache --virtual build-dependencies bind-tools curl tar xz jq python3 python3-dev py3-configobj py3-pip py3-setuptools build-base \
    snappy libheif dos2unix gcc g++ snappy-dev git libgcc libstdc++ linux-headers autoconf automake make nasm vips-dev vips

# Verify installed versions
RUN node --version && npm --version && python3 --version

RUN set -- --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    set -- "$@" --registry "$VERDACCIO_REGISTRY"; \
    fi && \
    npm install --quiet node-gyp@10.2.0 -g "$@" && npm install yarn -g --force "$@" && npm install --quiet ts-node@10.9.2 -g "$@"
RUN mkdir /srv/gauzy && chown -R node:node /srv/gauzy

COPY wait .deploy/api/entrypoint.prod.sh .deploy/api/entrypoint.compose.sh /
RUN chmod +x /wait /entrypoint.compose.sh /entrypoint.prod.sh && dos2unix /entrypoint.prod.sh && dos2unix /entrypoint.compose.sh

USER node:node

WORKDIR /srv/gauzy

COPY --chown=node:node apps/api/package.json ./apps/api/

COPY --chown=node:node packages/common/package.json ./packages/common/
COPY --chown=node:node packages/utils/package.json ./packages/utils/
COPY --chown=node:node packages/config/package.json ./packages/config/
COPY --chown=node:node packages/constants/package.json ./packages/constants/
COPY --chown=node:node packages/contracts/package.json ./packages/contracts/
COPY --chown=node:node packages/auth/package.json ./packages/auth/
COPY --chown=node:node packages/core/package.json ./packages/core/
COPY --chown=node:node packages/scheduler/package.json ./packages/scheduler/

# Copy plugins
COPY --chown=node:node packages/plugin/package.json ./packages/plugin/
COPY --chown=node:node packages/plugins/integration-activepieces/package.json ./packages/plugins/integration-activepieces/
COPY --chown=node:node packages/plugins/integration-ai/package.json ./packages/plugins/integration-ai/
COPY --chown=node:node packages/plugins/integration-hubstaff/package.json ./packages/plugins/integration-hubstaff/
COPY --chown=node:node packages/plugins/integration-upwork/package.json ./packages/plugins/integration-upwork/
COPY --chown=node:node packages/plugins/integration-github/package.json ./packages/plugins/integration-github/
COPY --chown=node:node packages/plugins/integration-jira/package.json ./packages/plugins/integration-jira/
COPY --chown=node:node packages/plugins/integration-linear/package.json ./packages/plugins/integration-linear/
COPY --chown=node:node packages/plugins/integration-asana/package.json ./packages/plugins/integration-asana/
COPY --chown=node:node packages/plugins/integration-trello/package.json ./packages/plugins/integration-trello/
COPY --chown=node:node packages/plugins/integration-make-com/package.json ./packages/plugins/integration-make-com/
COPY --chown=node:node packages/plugins/integration-sim/package.json ./packages/plugins/integration-sim/
COPY --chown=node:node packages/plugins/integration-plane/package.json ./packages/plugins/integration-plane/
COPY --chown=node:node packages/plugins/integration-ever-async/package.json ./packages/plugins/integration-ever-async/
COPY --chown=node:node packages/plugins/integration-ever-works/package.json ./packages/plugins/integration-ever-works/
COPY --chown=node:node packages/plugins/inbox/package.json ./packages/plugins/inbox/
COPY --chown=node:node packages/plugins/email-provider-resend/package.json ./packages/plugins/email-provider-resend/
COPY --chown=node:node packages/plugins/email-provider-postmark/package.json ./packages/plugins/email-provider-postmark/
COPY --chown=node:node packages/plugins/email-provider-mailgun/package.json ./packages/plugins/email-provider-mailgun/
COPY --chown=node:node packages/plugins/email-provider-sendgrid/package.json ./packages/plugins/email-provider-sendgrid/
COPY --chown=node:node packages/plugins/email-provider-ses/package.json ./packages/plugins/email-provider-ses/
COPY --chown=node:node packages/plugins/attendance/package.json ./packages/plugins/attendance/
COPY --chown=node:node packages/plugins/auth-keycloak/package.json ./packages/plugins/auth-keycloak/
COPY --chown=node:node packages/plugins/auth-oidc/package.json ./packages/plugins/auth-oidc/
COPY --chown=node:node packages/plugins/auth-zitadel/package.json ./packages/plugins/auth-zitadel/
COPY --chown=node:node packages/plugins/ever-instance/package.json ./packages/plugins/ever-instance/
COPY --chown=node:node packages/plugins/ever-stats/package.json ./packages/plugins/ever-stats/
COPY --chown=node:node packages/plugins/ever-connect/package.json ./packages/plugins/ever-connect/
COPY --chown=node:node packages/plugins/integration-zapier/package.json ./packages/plugins/integration-zapier/
COPY --chown=node:node packages/plugins/jitsu-analytics/package.json ./packages/plugins/jitsu-analytics/
COPY --chown=node:node packages/plugins/sentry-tracing/package.json ./packages/plugins/sentry-tracing/
COPY --chown=node:node packages/plugins/posthog/package.json ./packages/plugins/posthog/
COPY --chown=node:node packages/plugins/product-reviews/package.json ./packages/plugins/product-reviews/
COPY --chown=node:node packages/plugins/videos/package.json ./packages/plugins/videos/
COPY --chown=node:node packages/plugins/camshot/package.json ./packages/plugins/camshot/
COPY --chown=node:node packages/plugins/knowledge-base/package.json ./packages/plugins/knowledge-base/
COPY --chown=node:node packages/plugins/chat/package.json ./packages/plugins/chat/
COPY --chown=node:node packages/plugins/realtime/package.json ./packages/plugins/realtime/
COPY --chown=node:node packages/plugins/task-automations/package.json ./packages/plugins/task-automations/
COPY --chown=node:node packages/plugins/report-builder/package.json ./packages/plugins/report-builder/
COPY --chown=node:node packages/plugins/integration-hub/package.json ./packages/plugins/integration-hub/
COPY --chown=node:node packages/plugins/accounting/package.json ./packages/plugins/accounting/
COPY --chown=node:node packages/plugins/advanced-access/package.json ./packages/plugins/advanced-access/
COPY --chown=node:node packages/plugins/changelog/package.json ./packages/plugins/changelog/
COPY --chown=node:node packages/plugins/job-search/package.json ./packages/plugins/job-search/
COPY --chown=node:node packages/plugins/job-proposal/package.json ./packages/plugins/job-proposal/
COPY --chown=node:node packages/plugins/soundshot/package.json ./packages/plugins/soundshot/
COPY --chown=node:node packages/plugins/registry/package.json ./packages/plugins/registry/
COPY --chown=node:node packages/plugins/ai-chat/package.json ./packages/plugins/ai-chat/
COPY --chown=node:node packages/plugins/ai-provider-anthropic/package.json ./packages/plugins/ai-provider-anthropic/
COPY --chown=node:node packages/plugins/ai-provider-openai/package.json ./packages/plugins/ai-provider-openai/
COPY --chown=node:node packages/plugins/ai-provider-openrouter/package.json ./packages/plugins/ai-provider-openrouter/
COPY --chown=node:node packages/plugins/ai-provider-vercel-gateway/package.json ./packages/plugins/ai-provider-vercel-gateway/
COPY --chown=node:node packages/plugins/ai-provider-gauzy-ai/package.json ./packages/plugins/ai-provider-gauzy-ai/
COPY --chown=node:node packages/plugins/ai-provider-gemini/package.json ./packages/plugins/ai-provider-gemini/
COPY --chown=node:node packages/plugins/ai-provider-grok/package.json ./packages/plugins/ai-provider-grok/
COPY --chown=node:node packages/plugins/ai-provider-groq/package.json ./packages/plugins/ai-provider-groq/
COPY --chown=node:node packages/plugins/ai-provider-mistral/package.json ./packages/plugins/ai-provider-mistral/
COPY --chown=node:node packages/plugins/ai-provider-deepgram/package.json ./packages/plugins/ai-provider-deepgram/
COPY --chown=node:node packages/plugins/ai-provider-elevenlabs/package.json ./packages/plugins/ai-provider-elevenlabs/
COPY --chown=node:node packages/plugins/ai-provider-speaches/package.json ./packages/plugins/ai-provider-speaches/
COPY --chown=node:node packages/plugins/ai-provider-localai/package.json ./packages/plugins/ai-provider-localai/
COPY --chown=node:node packages/plugins/ai-provider-whisper-cpp/package.json ./packages/plugins/ai-provider-whisper-cpp/
COPY --chown=node:node packages/plugins/ai-provider-openai-compatible/package.json ./packages/plugins/ai-provider-openai-compatible/
COPY --chown=node:node packages/plugins/docs/package.json ./packages/plugins/docs/
COPY --chown=node:node packages/plugins/catalog/package.json ./packages/plugins/catalog/
COPY --chown=node:node packages/plugins/pricing/package.json ./packages/plugins/pricing/
COPY --chown=node:node packages/plugins/tax/package.json ./packages/plugins/tax/
COPY --chown=node:node packages/plugins/inventory/package.json ./packages/plugins/inventory/
COPY --chown=node:node packages/plugins/inventory-valuation/package.json ./packages/plugins/inventory-valuation/
COPY --chown=node:node packages/plugins/warehouse/package.json ./packages/plugins/warehouse/
COPY --chown=node:node packages/plugins/cart/package.json ./packages/plugins/cart/
COPY --chown=node:node packages/plugins/order/package.json ./packages/plugins/order/
COPY --chown=node:node packages/plugins/payment/package.json ./packages/plugins/payment/
COPY --chown=node:node packages/plugins/promotion/package.json ./packages/plugins/promotion/
COPY --chown=node:node packages/plugins/fulfillment/package.json ./packages/plugins/fulfillment/
COPY --chown=node:node packages/plugins/returns/package.json ./packages/plugins/returns/
COPY --chown=node:node packages/plugins/subscription/package.json ./packages/plugins/subscription/
COPY --chown=node:node packages/plugins/purchasing/package.json ./packages/plugins/purchasing/
COPY --chown=node:node packages/plugins/entitlement/package.json ./packages/plugins/entitlement/
COPY --chown=node:node packages/plugins/manufacturing/package.json ./packages/plugins/manufacturing/
COPY --chown=node:node packages/plugins/marketplace/package.json ./packages/plugins/marketplace/
COPY --chown=node:node packages/plugins/search/package.json ./packages/plugins/search/
COPY --chown=node:node packages/plugins/shifts/package.json ./packages/plugins/shifts/
COPY --chown=node:node packages/plugins/business-documents/package.json ./packages/plugins/business-documents/
COPY --chown=node:node packages/plugins/time-off-policies/package.json ./packages/plugins/time-off-policies/
COPY --chown=node:node packages/plugins/performance-reviews/package.json ./packages/plugins/performance-reviews/
COPY --chown=node:node packages/plugins/organization-structure/package.json ./packages/plugins/organization-structure/
COPY --chown=node:node packages/plugins/hr-lifecycle/package.json ./packages/plugins/hr-lifecycle/
COPY --chown=node:node packages/plugins/payroll/package.json ./packages/plugins/payroll/
COPY --chown=node:node packages/plugins/fixed-assets/package.json ./packages/plugins/fixed-assets/
COPY --chown=node:node packages/plugins/admin-console/package.json ./packages/plugins/admin-console/

# We do not build Wakatime plugin here, because it is used in Desktop Apps for now
# COPY --chown=node:node packages/plugins/integration-wakatime/package.json ./packages/plugins/integration-wakatime/

COPY --chown=node:node decorate-angular-cli.js lerna.json package.json yarn.lock ./
# Vendored packages the lockfile resolves from file: (vendor/nebular/README.md)
COPY --chown=node:node vendor ./vendor
COPY --chown=node:node .scripts/postinstall.js ./.scripts/

# Copy patch-package patches so `yarn postinstall.manual` (patch-package) can apply them.
# Without this, patch-package prints "No patch files found" and the typeorm v1 compat
# patch (string[] relations/select types + runtime shim) is never applied, breaking the build.
COPY --chown=node:node patches ./patches

# VERDACCIO_TOKEN arrives as a BuildKit secret (optional; absent file → private registry
# skipped). Registry rewrite, install and .npmrc/.yarnrc cleanup happen in ONE RUN so the
# token never persists in any layer.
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

FROM node:26.12.1-alpine3.24 AS prod-dependencies

ENV CI=true

# We make NODE_ENV passed as build argument to be available in this stage
ARG NODE_ENV

# Set Python interpreter for `node-gyp` to use
ENV PYTHON=/usr/bin/python

# Global npm installs: internal Verdaccio cache when reachable + fetch retries (see the
# dependencies stage).
ARG VERDACCIO_REGISTRY=""

RUN set -- --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    set -- "$@" --registry "$VERDACCIO_REGISTRY"; \
    fi && \
    apk --update add bash && npm i -g npm@9 "$@" \
    && apk add --no-cache --virtual build-dependencies bind-tools curl tar xz jq python3 python3-dev py3-configobj py3-pip py3-setuptools build-base \
    snappy libheif dos2unix gcc g++ snappy-dev git libgcc libstdc++ linux-headers autoconf automake make nasm vips-dev vips

# Verify installed versions
RUN node --version && npm --version && python3 --version

RUN set -- --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    set -- "$@" --registry "$VERDACCIO_REGISTRY"; \
    fi && \
    npm install --quiet node-gyp@10.2.0 -g "$@" && npm install yarn -g --force "$@" && npm install --quiet ts-node@10.9.2 -g "$@"
RUN mkdir /srv/gauzy && chown -R node:node /srv/gauzy

USER node:node

WORKDIR /srv/gauzy

COPY --chown=node:node apps/api/package.json ./apps/api/

COPY --chown=node:node packages/common/package.json ./packages/common/
COPY --chown=node:node packages/utils/package.json ./packages/utils/
COPY --chown=node:node packages/config/package.json ./packages/config/
COPY --chown=node:node packages/constants/package.json ./packages/constants/
COPY --chown=node:node packages/contracts/package.json ./packages/contracts/
COPY --chown=node:node packages/auth/package.json ./packages/auth/
COPY --chown=node:node packages/core/package.json ./packages/core/
COPY --chown=node:node packages/scheduler/package.json ./packages/scheduler/

# Copy plugins
COPY --chown=node:node packages/plugin/package.json ./packages/plugin/
COPY --chown=node:node packages/plugins/integration-activepieces/package.json ./packages/plugins/integration-activepieces/
COPY --chown=node:node packages/plugins/integration-ai/package.json ./packages/plugins/integration-ai/
COPY --chown=node:node packages/plugins/integration-hubstaff/package.json ./packages/plugins/integration-hubstaff/
COPY --chown=node:node packages/plugins/integration-upwork/package.json ./packages/plugins/integration-upwork/
COPY --chown=node:node packages/plugins/integration-github/package.json ./packages/plugins/integration-github/
COPY --chown=node:node packages/plugins/integration-jira/package.json ./packages/plugins/integration-jira/
COPY --chown=node:node packages/plugins/integration-linear/package.json ./packages/plugins/integration-linear/
COPY --chown=node:node packages/plugins/integration-asana/package.json ./packages/plugins/integration-asana/
COPY --chown=node:node packages/plugins/integration-trello/package.json ./packages/plugins/integration-trello/
COPY --chown=node:node packages/plugins/integration-make-com/package.json ./packages/plugins/integration-make-com/
COPY --chown=node:node packages/plugins/integration-sim/package.json ./packages/plugins/integration-sim/
COPY --chown=node:node packages/plugins/integration-plane/package.json ./packages/plugins/integration-plane/
COPY --chown=node:node packages/plugins/integration-ever-async/package.json ./packages/plugins/integration-ever-async/
COPY --chown=node:node packages/plugins/integration-ever-works/package.json ./packages/plugins/integration-ever-works/
COPY --chown=node:node packages/plugins/inbox/package.json ./packages/plugins/inbox/
COPY --chown=node:node packages/plugins/email-provider-resend/package.json ./packages/plugins/email-provider-resend/
COPY --chown=node:node packages/plugins/email-provider-postmark/package.json ./packages/plugins/email-provider-postmark/
COPY --chown=node:node packages/plugins/email-provider-mailgun/package.json ./packages/plugins/email-provider-mailgun/
COPY --chown=node:node packages/plugins/email-provider-sendgrid/package.json ./packages/plugins/email-provider-sendgrid/
COPY --chown=node:node packages/plugins/email-provider-ses/package.json ./packages/plugins/email-provider-ses/
COPY --chown=node:node packages/plugins/attendance/package.json ./packages/plugins/attendance/
COPY --chown=node:node packages/plugins/auth-keycloak/package.json ./packages/plugins/auth-keycloak/
COPY --chown=node:node packages/plugins/auth-oidc/package.json ./packages/plugins/auth-oidc/
COPY --chown=node:node packages/plugins/auth-zitadel/package.json ./packages/plugins/auth-zitadel/
COPY --chown=node:node packages/plugins/ever-instance/package.json ./packages/plugins/ever-instance/
COPY --chown=node:node packages/plugins/ever-stats/package.json ./packages/plugins/ever-stats/
COPY --chown=node:node packages/plugins/ever-connect/package.json ./packages/plugins/ever-connect/
COPY --chown=node:node packages/plugins/integration-zapier/package.json ./packages/plugins/integration-zapier/
COPY --chown=node:node packages/plugins/jitsu-analytics/package.json ./packages/plugins/jitsu-analytics/
COPY --chown=node:node packages/plugins/sentry-tracing/package.json ./packages/plugins/sentry-tracing/
COPY --chown=node:node packages/plugins/posthog/package.json ./packages/plugins/posthog/
COPY --chown=node:node packages/plugins/product-reviews/package.json ./packages/plugins/product-reviews/
COPY --chown=node:node packages/plugins/videos/package.json ./packages/plugins/videos/
COPY --chown=node:node packages/plugins/camshot/package.json ./packages/plugins/camshot/
COPY --chown=node:node packages/plugins/knowledge-base/package.json ./packages/plugins/knowledge-base/
COPY --chown=node:node packages/plugins/chat/package.json ./packages/plugins/chat/
COPY --chown=node:node packages/plugins/realtime/package.json ./packages/plugins/realtime/
COPY --chown=node:node packages/plugins/task-automations/package.json ./packages/plugins/task-automations/
COPY --chown=node:node packages/plugins/report-builder/package.json ./packages/plugins/report-builder/
COPY --chown=node:node packages/plugins/integration-hub/package.json ./packages/plugins/integration-hub/
COPY --chown=node:node packages/plugins/accounting/package.json ./packages/plugins/accounting/
COPY --chown=node:node packages/plugins/advanced-access/package.json ./packages/plugins/advanced-access/
COPY --chown=node:node packages/plugins/changelog/package.json ./packages/plugins/changelog/
COPY --chown=node:node packages/plugins/job-search/package.json ./packages/plugins/job-search/
COPY --chown=node:node packages/plugins/job-proposal/package.json ./packages/plugins/job-proposal/
COPY --chown=node:node packages/plugins/soundshot/package.json ./packages/plugins/soundshot/
COPY --chown=node:node packages/plugins/registry/package.json ./packages/plugins/registry/
COPY --chown=node:node packages/plugins/ai-chat/package.json ./packages/plugins/ai-chat/
COPY --chown=node:node packages/plugins/ai-provider-anthropic/package.json ./packages/plugins/ai-provider-anthropic/
COPY --chown=node:node packages/plugins/ai-provider-openai/package.json ./packages/plugins/ai-provider-openai/
COPY --chown=node:node packages/plugins/ai-provider-openrouter/package.json ./packages/plugins/ai-provider-openrouter/
COPY --chown=node:node packages/plugins/ai-provider-vercel-gateway/package.json ./packages/plugins/ai-provider-vercel-gateway/
COPY --chown=node:node packages/plugins/ai-provider-gauzy-ai/package.json ./packages/plugins/ai-provider-gauzy-ai/
COPY --chown=node:node packages/plugins/ai-provider-gemini/package.json ./packages/plugins/ai-provider-gemini/
COPY --chown=node:node packages/plugins/ai-provider-grok/package.json ./packages/plugins/ai-provider-grok/
COPY --chown=node:node packages/plugins/ai-provider-groq/package.json ./packages/plugins/ai-provider-groq/
COPY --chown=node:node packages/plugins/ai-provider-mistral/package.json ./packages/plugins/ai-provider-mistral/
COPY --chown=node:node packages/plugins/ai-provider-deepgram/package.json ./packages/plugins/ai-provider-deepgram/
COPY --chown=node:node packages/plugins/ai-provider-elevenlabs/package.json ./packages/plugins/ai-provider-elevenlabs/
COPY --chown=node:node packages/plugins/ai-provider-speaches/package.json ./packages/plugins/ai-provider-speaches/
COPY --chown=node:node packages/plugins/ai-provider-localai/package.json ./packages/plugins/ai-provider-localai/
COPY --chown=node:node packages/plugins/ai-provider-whisper-cpp/package.json ./packages/plugins/ai-provider-whisper-cpp/
COPY --chown=node:node packages/plugins/ai-provider-openai-compatible/package.json ./packages/plugins/ai-provider-openai-compatible/
COPY --chown=node:node packages/plugins/docs/package.json ./packages/plugins/docs/
COPY --chown=node:node packages/plugins/catalog/package.json ./packages/plugins/catalog/
COPY --chown=node:node packages/plugins/pricing/package.json ./packages/plugins/pricing/
COPY --chown=node:node packages/plugins/tax/package.json ./packages/plugins/tax/
COPY --chown=node:node packages/plugins/inventory/package.json ./packages/plugins/inventory/
COPY --chown=node:node packages/plugins/inventory-valuation/package.json ./packages/plugins/inventory-valuation/
COPY --chown=node:node packages/plugins/warehouse/package.json ./packages/plugins/warehouse/
COPY --chown=node:node packages/plugins/cart/package.json ./packages/plugins/cart/
COPY --chown=node:node packages/plugins/order/package.json ./packages/plugins/order/
COPY --chown=node:node packages/plugins/payment/package.json ./packages/plugins/payment/
COPY --chown=node:node packages/plugins/promotion/package.json ./packages/plugins/promotion/
COPY --chown=node:node packages/plugins/fulfillment/package.json ./packages/plugins/fulfillment/
COPY --chown=node:node packages/plugins/returns/package.json ./packages/plugins/returns/
COPY --chown=node:node packages/plugins/subscription/package.json ./packages/plugins/subscription/
COPY --chown=node:node packages/plugins/purchasing/package.json ./packages/plugins/purchasing/
COPY --chown=node:node packages/plugins/entitlement/package.json ./packages/plugins/entitlement/
COPY --chown=node:node packages/plugins/manufacturing/package.json ./packages/plugins/manufacturing/
COPY --chown=node:node packages/plugins/marketplace/package.json ./packages/plugins/marketplace/
COPY --chown=node:node packages/plugins/search/package.json ./packages/plugins/search/
COPY --chown=node:node packages/plugins/shifts/package.json ./packages/plugins/shifts/
COPY --chown=node:node packages/plugins/business-documents/package.json ./packages/plugins/business-documents/
COPY --chown=node:node packages/plugins/time-off-policies/package.json ./packages/plugins/time-off-policies/
COPY --chown=node:node packages/plugins/performance-reviews/package.json ./packages/plugins/performance-reviews/
COPY --chown=node:node packages/plugins/organization-structure/package.json ./packages/plugins/organization-structure/
COPY --chown=node:node packages/plugins/hr-lifecycle/package.json ./packages/plugins/hr-lifecycle/
COPY --chown=node:node packages/plugins/payroll/package.json ./packages/plugins/payroll/
COPY --chown=node:node packages/plugins/fixed-assets/package.json ./packages/plugins/fixed-assets/
COPY --chown=node:node packages/plugins/admin-console/package.json ./packages/plugins/admin-console/

# We do not build here Wakatime plugin, because it used in Desktop Apps for now
# COPY --chown=node:node packages/plugins/integration-wakatime/package.json ./packages/plugins/integration-wakatime/

COPY --chown=node:node decorate-angular-cli.js lerna.json package.json yarn.lock ./
# Vendored packages the lockfile resolves from file: (vendor/nebular/README.md)
COPY --chown=node:node vendor ./vendor
COPY --chown=node:node .scripts/postinstall.js ./.scripts/

# Copy patch-package patches so `yarn postinstall.manual` (patch-package) can apply them
# (see note in the dependencies stage above).
COPY --chown=node:node patches ./patches

# VERDACCIO_TOKEN as a BuildKit secret — same single-RUN hygiene as the dependencies stage.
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

# We remove Angular modules as it's not used in APIs
RUN rm -r node_modules/@angular

# Exclude @gauzy directories before copying because we copy
# those within custom webpack in apps/api/config/custom-webpack.config.js
# RUN rm -r node_modules/@gauzy

FROM node:26.12.1-alpine3.24 AS development

# The node:26 images ship without Yarn (`/bin/sh: yarn: not found` here on Node 26): every stage
# that runs a yarn script installs the version package.json pins (`packageManager`).
# Internal Verdaccio cache when reachable + fetch retries (see the dependencies stage).
ARG VERDACCIO_REGISTRY=""
RUN set -- --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    set -- "$@" --registry "$VERDACCIO_REGISTRY"; \
    fi && \
    npm install -g yarn@1.22.22 "$@"

USER node:node

WORKDIR /srv/gauzy

COPY --chown=node:node --from=dependencies /wait /entrypoint.prod.sh /entrypoint.compose.sh /
COPY --chown=node:node --from=dependencies /srv/gauzy .
COPY . .

FROM node:26.12.1-alpine3.24 AS build

# The node:26 images ship without Yarn (`/bin/sh: yarn: not found` here on Node 26): every stage
# that runs a yarn script installs the version package.json pins (`packageManager`).
# Internal Verdaccio cache when reachable + fetch retries (see the dependencies stage).
ARG VERDACCIO_REGISTRY=""
RUN set -- --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 && \
    if [ -n "$VERDACCIO_REGISTRY" ] && wget -q -T 5 -O /dev/null "${VERDACCIO_REGISTRY%/}/-/ping"; then \
    set -- "$@" --registry "$VERDACCIO_REGISTRY"; \
    fi && \
    npm install -g yarn@1.22.22 "$@"

WORKDIR /srv/gauzy

RUN mkdir dist

# Per-package node_modules created by the workspace install in the dependencies stage
# (non-hoisted deps + .bin shims). Node module resolution needs them next to each
# package/app source, and the production stage re-nests packages/*/node_modules under
# node_modules/@gauzy/<pkg>. These trees are small (<1GB total) — unlike the root
# node_modules, which is bind-mounted below instead of being copied into a layer.
COPY --chown=node:node --from=dependencies /srv/gauzy/packages ./packages
COPY --chown=node:node --from=dependencies /srv/gauzy/apps ./apps

# Full source from the build context (root/per-package node_modules and dist are
# .dockerignore'd, so this merges source files over the trees copied above).
COPY --chown=node:node . .

ENV CI=true

# We make NODE_ENV and other env vars passed as build argument to be available in this stage
ARG NODE_ENV
ARG DEMO
ARG NODE_OPTIONS
ARG NX_BRANCH

ENV NODE_OPTIONS=${NODE_OPTIONS:-"--max-old-space-size=30000"}
ENV NODE_ENV=${NODE_ENV}
ENV DEMO=${DEMO:-false}

ENV IS_DOCKER=true

# The org's Nx Cloud is disabled — do not flip this (builds hard-fail with auth errors).
ENV NX_NO_CLOUD=true
ENV NX_BRANCH=${NX_BRANCH}

# The multi-GB root node_modules is bind-mounted from the dependencies stage for this RUN
# only — it never lands in a persisted layer (this was the main cause of the 44GB+
# build-time disk footprint, see issue #9791). `rw` allows transient cache writes into
# the mount, which are discarded after the step. The @gauzy/* symlinks inside the mount
# resolve to /srv/gauzy/packages|apps on this stage's fs — that is why the source COPYs
# above must happen before this RUN.
# The nx local task cache (.nx/cache — NOT disabled by CI=true) is written to the stage
# fs and would duplicate every build output into this layer, so it is deleted in the
# same RUN. (The Angular CLI disk cache IS disabled under CI.)
# NX_CLOUD_ACCESS_TOKEN is an optional build secret (inert while NX_NO_CLOUD=true).
RUN --mount=type=bind,from=dependencies,source=/srv/gauzy/node_modules,target=/srv/gauzy/node_modules,rw \
    --mount=type=secret,id=NX_CLOUD_ACCESS_TOKEN,uid=1000 \
    export NX_CLOUD_ACCESS_TOKEN="$(cat /run/secrets/NX_CLOUD_ACCESS_TOKEN 2>/dev/null || true)" && \
    if [ "$NODE_ENV" = "production" ]; then \
    yarn build:api:prod:docker; \
    else \
    yarn build:api:dev:docker; \
    fi && \
    rm -rf ./.nx

# Exclude @gauzy directories before copying because we copy
# those within custom webpack in apps/api/config/custom-webpack.config.js
# RUN rm -r dist/apps/api/node_modules/@gauzy

FROM node:26.12.1-alpine3.24 AS production

WORKDIR /srv/gauzy

COPY --chown=node:node --from=dependencies /wait /entrypoint.prod.sh /entrypoint.compose.sh ./

# NOTE: packages/ is intentionally NOT copied into this stage — the old flow copied it
# and later ran `rm -rf ./packages` (the data still persisted in the layer). The
# node_modules assembly RUN below reads it through a bind mount instead.

# Copy static assets files which used for example in the seeds (e.g. images for features, reports, screenshots)
COPY --chown=node:node apps/api/src/assets apps/api/src/assets

# Copy folder to which we later move static assets (e.g. images for features, reports, screenshots)
COPY --chown=node:node apps/api/public apps/api/public

# Copy static assets used in seeds (e.g. reports screenshots images, see report.seed.ts) to public folder.
# We are doing it in the seed code too, however if DB seed already was done one time and
# docker container rebuilds, we will not have images unless we copy them during docker build manually here.
COPY --chown=node:node apps/api/src/assets/seed apps/api/public

COPY --chown=node:node --from=build /srv/gauzy/dist/apps/api .

# The build has two entry points: main.js (the API) and migration.js (the migration CLI, see
# apps/api/src/migration.ts and additionalEntryPoints in apps/api/project.json). A deployment that sets
# DB_MIGRATIONS_RUN=false applies its migrations with one run of this image per release:
#     node migration.js migration:run
# (in Kubernetes: a Job with `args: ["node", "migration.js", "migration:run"]`, the entrypoint only execs it).
# Fail the build if either entry is missing rather than ship an image that cannot migrate.
RUN test -f main.js && test -f migration.js

# Assemble the runtime node_modules in a SINGLE layer, reading the source trees through
# bind mounts so they are never duplicated into this image:
#  1. merge the production node_modules from prod-dependencies with cp -rn (no-clobber:
#     the webpack-built @gauzy packages already inside dist/apps/api/node_modules WIN —
#     this precedence is load-bearing, see custom-webpack.config.js);
#  2. re-nest each workspace package's own node_modules (its non-hoisted deps from the
#     workspace install) under node_modules/@gauzy/<pkg> — required for Node module
#     resolution at runtime. Wakatime plugin is intentionally absent (Desktop Apps only).
RUN --mount=type=bind,from=prod-dependencies,source=/srv/gauzy/node_modules,target=/mnt/prod_node_modules \
    --mount=type=bind,from=build,source=/srv/gauzy/packages,target=/mnt/packages \
    mkdir -p ./node_modules && \
    cp -rn /mnt/prod_node_modules/* ./node_modules/ && \
    cp -r /mnt/packages/auth/node_modules ./node_modules/@gauzy/auth/ && \
    cp -r /mnt/packages/common/node_modules ./node_modules/@gauzy/common/ && \
    cp -r /mnt/packages/utils/node_modules ./node_modules/@gauzy/utils/ && \
    cp -r /mnt/packages/config/node_modules ./node_modules/@gauzy/config/ && \
    cp -r /mnt/packages/contracts/node_modules ./node_modules/@gauzy/contracts/ && \
    cp -r /mnt/packages/core/node_modules ./node_modules/@gauzy/core/ && \
    cp -r /mnt/packages/scheduler/node_modules ./node_modules/@gauzy/scheduler/ && \
    cp -r /mnt/packages/plugins/changelog/node_modules ./node_modules/@gauzy/plugin-changelog/ && \
    if [ -d /mnt/packages/plugins/chat/node_modules ]; then cp -r /mnt/packages/plugins/chat/node_modules ./node_modules/@gauzy/plugin-chat/; fi && \
    if [ -d /mnt/packages/plugins/task-automations/node_modules ]; then cp -r /mnt/packages/plugins/task-automations/node_modules ./node_modules/@gauzy/plugin-task-automations/; fi && \
    if [ -d /mnt/packages/plugins/report-builder/node_modules ]; then cp -r /mnt/packages/plugins/report-builder/node_modules ./node_modules/@gauzy/plugin-report-builder/; fi && \
    cp -r /mnt/packages/plugins/integration-activepieces/node_modules ./node_modules/@gauzy/plugin-integration-activepieces/ && \
    cp -r /mnt/packages/plugins/integration-ai/node_modules ./node_modules/@gauzy/plugin-integration-ai/ && \
    cp -r /mnt/packages/plugins/integration-github/node_modules ./node_modules/@gauzy/plugin-integration-github/ && \
    cp -r /mnt/packages/plugins/integration-hubstaff/node_modules ./node_modules/@gauzy/plugin-integration-hubstaff/ && \
    cp -r /mnt/packages/plugins/integration-jira/node_modules ./node_modules/@gauzy/plugin-integration-jira/ && \
    if [ -d /mnt/packages/plugins/integration-linear/node_modules ]; then cp -r /mnt/packages/plugins/integration-linear/node_modules ./node_modules/@gauzy/plugin-integration-linear/; fi && \
    if [ -d /mnt/packages/plugins/integration-asana/node_modules ]; then cp -r /mnt/packages/plugins/integration-asana/node_modules ./node_modules/@gauzy/plugin-integration-asana/; fi && \
    if [ -d /mnt/packages/plugins/integration-trello/node_modules ]; then cp -r /mnt/packages/plugins/integration-trello/node_modules ./node_modules/@gauzy/plugin-integration-trello/; fi && \
    cp -r /mnt/packages/plugins/integration-make-com/node_modules ./node_modules/@gauzy/plugin-integration-make-com/ && \
    cp -r /mnt/packages/plugins/integration-sim/node_modules ./node_modules/@gauzy/plugin-integration-sim/ && \
    cp -r /mnt/packages/plugins/integration-plane/node_modules ./node_modules/@gauzy/plugin-integration-plane/ && \
    if [ -d /mnt/packages/plugins/integration-ever-async/node_modules ]; then cp -r /mnt/packages/plugins/integration-ever-async/node_modules ./node_modules/@gauzy/plugin-integration-ever-async/; fi && \
    if [ -d /mnt/packages/plugins/integration-ever-works/node_modules ]; then cp -r /mnt/packages/plugins/integration-ever-works/node_modules ./node_modules/@gauzy/plugin-integration-ever-works/; fi && \
    if [ -d /mnt/packages/plugins/inbox/node_modules ]; then cp -r /mnt/packages/plugins/inbox/node_modules ./node_modules/@gauzy/plugin-inbox/; fi && \
    if [ -d /mnt/packages/plugins/email-provider-resend/node_modules ]; then cp -r /mnt/packages/plugins/email-provider-resend/node_modules ./node_modules/@gauzy/plugin-email-provider-resend/; fi && \
    if [ -d /mnt/packages/plugins/email-provider-postmark/node_modules ]; then cp -r /mnt/packages/plugins/email-provider-postmark/node_modules ./node_modules/@gauzy/plugin-email-provider-postmark/; fi && \
    if [ -d /mnt/packages/plugins/email-provider-mailgun/node_modules ]; then cp -r /mnt/packages/plugins/email-provider-mailgun/node_modules ./node_modules/@gauzy/plugin-email-provider-mailgun/; fi && \
    if [ -d /mnt/packages/plugins/email-provider-sendgrid/node_modules ]; then cp -r /mnt/packages/plugins/email-provider-sendgrid/node_modules ./node_modules/@gauzy/plugin-email-provider-sendgrid/; fi && \
    if [ -d /mnt/packages/plugins/email-provider-ses/node_modules ]; then cp -r /mnt/packages/plugins/email-provider-ses/node_modules ./node_modules/@gauzy/plugin-email-provider-ses/; fi && \
    if [ -d /mnt/packages/plugins/attendance/node_modules ]; then cp -r /mnt/packages/plugins/attendance/node_modules ./node_modules/@gauzy/plugin-attendance/; fi && \
    if [ -d /mnt/packages/plugins/auth-keycloak/node_modules ]; then cp -r /mnt/packages/plugins/auth-keycloak/node_modules ./node_modules/@gauzy/plugin-auth-keycloak/; fi && \
    if [ -d /mnt/packages/plugins/auth-oidc/node_modules ]; then cp -r /mnt/packages/plugins/auth-oidc/node_modules ./node_modules/@gauzy/plugin-auth-oidc/; fi && \
    if [ -d /mnt/packages/plugins/auth-zitadel/node_modules ]; then cp -r /mnt/packages/plugins/auth-zitadel/node_modules ./node_modules/@gauzy/plugin-auth-zitadel/; fi && \
    if [ -d /mnt/packages/plugins/ever-instance/node_modules ]; then cp -r /mnt/packages/plugins/ever-instance/node_modules ./node_modules/@gauzy/plugin-ever-instance/; fi && \
    if [ -d /mnt/packages/plugins/ever-stats/node_modules ]; then cp -r /mnt/packages/plugins/ever-stats/node_modules ./node_modules/@gauzy/plugin-ever-stats/; fi && \
    if [ -d /mnt/packages/plugins/ever-connect/node_modules ]; then cp -r /mnt/packages/plugins/ever-connect/node_modules ./node_modules/@gauzy/plugin-ever-connect/; fi && \
    cp -r /mnt/packages/plugins/integration-upwork/node_modules ./node_modules/@gauzy/plugin-integration-upwork/ && \
    cp -r /mnt/packages/plugins/integration-zapier/node_modules ./node_modules/@gauzy/plugin-integration-zapier/ && \
    cp -r /mnt/packages/plugins/jitsu-analytics/node_modules ./node_modules/@gauzy/plugin-jitsu-analytics/ && \
    cp -r /mnt/packages/plugins/job-proposal/node_modules ./node_modules/@gauzy/plugin-job-proposal/ && \
    cp -r /mnt/packages/plugins/job-search/node_modules ./node_modules/@gauzy/plugin-job-search/ && \
    cp -r /mnt/packages/plugins/knowledge-base/node_modules ./node_modules/@gauzy/plugin-knowledge-base/ && \
    cp -r /mnt/packages/plugins/camshot/node_modules ./node_modules/@gauzy/plugin-camshot/ && \
    cp -r /mnt/packages/plugins/product-reviews/node_modules ./node_modules/@gauzy/plugin-product-reviews/ && \
    cp -r /mnt/packages/plugins/sentry-tracing/node_modules ./node_modules/@gauzy/plugin-sentry/ && \
    cp -r /mnt/packages/plugins/posthog/node_modules ./node_modules/@gauzy/plugin-posthog/ && \
    cp -r /mnt/packages/plugins/videos/node_modules ./node_modules/@gauzy/plugin-videos/ && \
    cp -r /mnt/packages/plugins/soundshot/node_modules ./node_modules/@gauzy/plugin-soundshot/ && \
    cp -r /mnt/packages/plugins/registry/node_modules ./node_modules/@gauzy/plugin-registry/ && \
    if [ -d /mnt/packages/plugins/realtime/node_modules ]; then cp -r /mnt/packages/plugins/realtime/node_modules ./node_modules/@gauzy/plugin-realtime/; fi && \
    cp -r /mnt/packages/plugins/ai-chat/node_modules ./node_modules/@gauzy/plugin-ai-chat/ && \
    cp -r /mnt/packages/plugins/ai-provider-anthropic/node_modules ./node_modules/@gauzy/plugin-ai-provider-anthropic/ && \
    cp -r /mnt/packages/plugins/ai-provider-openai/node_modules ./node_modules/@gauzy/plugin-ai-provider-openai/ && \
    cp -r /mnt/packages/plugins/ai-provider-openrouter/node_modules ./node_modules/@gauzy/plugin-ai-provider-openrouter/ && \
    cp -r /mnt/packages/plugins/ai-provider-vercel-gateway/node_modules ./node_modules/@gauzy/plugin-ai-provider-vercel-gateway/ && \
    cp -r /mnt/packages/plugins/ai-provider-gauzy-ai/node_modules ./node_modules/@gauzy/plugin-ai-provider-gauzy-ai/ && \
    cp -r /mnt/packages/plugins/ai-provider-gemini/node_modules ./node_modules/@gauzy/plugin-ai-provider-gemini/ && \
    cp -r /mnt/packages/plugins/ai-provider-grok/node_modules ./node_modules/@gauzy/plugin-ai-provider-grok/ && \
    cp -r /mnt/packages/plugins/ai-provider-groq/node_modules ./node_modules/@gauzy/plugin-ai-provider-groq/ && \
    cp -r /mnt/packages/plugins/ai-provider-mistral/node_modules ./node_modules/@gauzy/plugin-ai-provider-mistral/ && \
    cp -r /mnt/packages/plugins/ai-provider-deepgram/node_modules ./node_modules/@gauzy/plugin-ai-provider-deepgram/ && \
    cp -r /mnt/packages/plugins/ai-provider-elevenlabs/node_modules ./node_modules/@gauzy/plugin-ai-provider-elevenlabs/ && \
    cp -r /mnt/packages/plugins/ai-provider-speaches/node_modules ./node_modules/@gauzy/plugin-ai-provider-speaches/ && \
    cp -r /mnt/packages/plugins/ai-provider-localai/node_modules ./node_modules/@gauzy/plugin-ai-provider-localai/ && \
    cp -r /mnt/packages/plugins/ai-provider-whisper-cpp/node_modules ./node_modules/@gauzy/plugin-ai-provider-whisper-cpp/ && \
    cp -r /mnt/packages/plugins/ai-provider-openai-compatible/node_modules ./node_modules/@gauzy/plugin-ai-provider-openai-compatible/ && \
    cp -r /mnt/packages/plugins/docs/node_modules ./node_modules/@gauzy/plugin-docs/ && \
    cp -r /mnt/packages/plugins/catalog/node_modules ./node_modules/@gauzy/plugin-catalog/ && \
    cp -r /mnt/packages/plugins/pricing/node_modules ./node_modules/@gauzy/plugin-pricing/ && \
    cp -r /mnt/packages/plugins/tax/node_modules ./node_modules/@gauzy/plugin-tax/ && \
    cp -r /mnt/packages/plugins/inventory/node_modules ./node_modules/@gauzy/plugin-inventory/ && \
    if [ -d /mnt/packages/plugins/inventory-valuation/node_modules ]; then cp -r /mnt/packages/plugins/inventory-valuation/node_modules ./node_modules/@gauzy/plugin-inventory-valuation/; fi && \
    cp -r /mnt/packages/plugins/warehouse/node_modules ./node_modules/@gauzy/plugin-warehouse/ && \
    cp -r /mnt/packages/plugins/cart/node_modules ./node_modules/@gauzy/plugin-cart/ && \
    cp -r /mnt/packages/plugins/order/node_modules ./node_modules/@gauzy/plugin-order/ && \
    cp -r /mnt/packages/plugins/payment/node_modules ./node_modules/@gauzy/plugin-payment/ && \
    cp -r /mnt/packages/plugins/promotion/node_modules ./node_modules/@gauzy/plugin-promotion/ && \
    cp -r /mnt/packages/plugins/fulfillment/node_modules ./node_modules/@gauzy/plugin-fulfillment/ && \
    cp -r /mnt/packages/plugins/returns/node_modules ./node_modules/@gauzy/plugin-returns/ && \
    cp -r /mnt/packages/plugins/subscription/node_modules ./node_modules/@gauzy/plugin-subscription/ && \
    cp -r /mnt/packages/plugins/purchasing/node_modules ./node_modules/@gauzy/plugin-purchasing/ && \
    cp -r /mnt/packages/plugins/entitlement/node_modules ./node_modules/@gauzy/plugin-entitlement/ && \
    if [ -d /mnt/packages/plugins/manufacturing/node_modules ]; then cp -r /mnt/packages/plugins/manufacturing/node_modules ./node_modules/@gauzy/plugin-manufacturing/; fi && \
    cp -r /mnt/packages/plugins/marketplace/node_modules ./node_modules/@gauzy/plugin-marketplace/ && \
    cp -r /mnt/packages/plugins/search/node_modules ./node_modules/@gauzy/plugin-search/ && \
    if [ -d /mnt/packages/plugins/time-off-policies/node_modules ]; then cp -r /mnt/packages/plugins/time-off-policies/node_modules ./node_modules/@gauzy/plugin-time-off-policies/; fi && \
    if [ -d /mnt/packages/plugins/shifts/node_modules ]; then cp -r /mnt/packages/plugins/shifts/node_modules ./node_modules/@gauzy/plugin-shifts/; fi && \
    if [ -d /mnt/packages/plugins/business-documents/node_modules ]; then cp -r /mnt/packages/plugins/business-documents/node_modules ./node_modules/@gauzy/plugin-business-documents/; fi && \
    if [ -d /mnt/packages/plugins/fixed-assets/node_modules ]; then cp -r /mnt/packages/plugins/fixed-assets/node_modules ./node_modules/@gauzy/plugin-fixed-assets/; fi && \
    if [ -d /mnt/packages/plugins/admin-console/node_modules ]; then cp -r /mnt/packages/plugins/admin-console/node_modules ./node_modules/@gauzy/plugin-admin-console/; fi && \
    if [ -d /mnt/packages/plugins/integration-hub/node_modules ]; then cp -r /mnt/packages/plugins/integration-hub/node_modules ./node_modules/@gauzy/plugin-integration-hub/; fi && \
    if [ -d /mnt/packages/plugins/accounting/node_modules ]; then cp -r /mnt/packages/plugins/accounting/node_modules ./node_modules/@gauzy/plugin-accounting/; fi && \
    if [ -d /mnt/packages/plugins/advanced-access/node_modules ]; then cp -r /mnt/packages/plugins/advanced-access/node_modules ./node_modules/@gauzy/plugin-advanced-access/; fi && \
    if [ -d /mnt/packages/plugins/performance-reviews/node_modules ]; then cp -r /mnt/packages/plugins/performance-reviews/node_modules ./node_modules/@gauzy/plugin-performance-reviews/; fi && \
    if [ -d /mnt/packages/plugins/organization-structure/node_modules ]; then cp -r /mnt/packages/plugins/organization-structure/node_modules ./node_modules/@gauzy/plugin-organization-structure/; fi && \
    if [ -d /mnt/packages/plugins/hr-lifecycle/node_modules ]; then cp -r /mnt/packages/plugins/hr-lifecycle/node_modules ./node_modules/@gauzy/plugin-hr-lifecycle/; fi && \
    if [ -d /mnt/packages/plugins/payroll/node_modules ]; then cp -r /mnt/packages/plugins/payroll/node_modules ./node_modules/@gauzy/plugin-payroll/; fi

RUN mkdir /import && chown node:node /import && touch ormlogs.log && chown node:node ormlogs.log && chown node:node wait && \
    chmod +x wait entrypoint.compose.sh entrypoint.prod.sh && chown -R node:node apps/

USER node:node

ENV CI=true

# Neutral runtime defaults baked into the image. These are the SAME literal values the
# previous ${X:-default} expansions always produced (the corresponding build args never
# reached this stage, so every non-defaulted ENV here used to bake an empty string).
# Everything else — DB credentials, JWT/session secrets, mail, storage, integrations —
# must come from the orchestrator's runtime environment (k8s manifests, compose env_file);
# declaring secret-named ARG/ENV here would embed them in a public image and trigger
# buildx SecretsUsedInArgOrEnv warnings.
ENV NODE_OPTIONS="--max-old-space-size=12288"
ENV NODE_ENV=production

# Deployed release version (git tag) + commit SHA — exposed at runtime by
# GET /api/version so the web footer can show them and flag an API/web drift.
# Public build info (not secrets); safe to bake into the image.
ARG GAUZY_APP_VERSION
ARG GAUZY_APP_COMMIT
ENV GAUZY_APP_VERSION=${GAUZY_APP_VERSION}
ENV GAUZY_APP_COMMIT=${GAUZY_APP_COMMIT}

ENV API_HOST=api
ENV API_PORT=3000

ENV API_BASE_URL=http://localhost:3000
ENV CLIENT_BASE_URL=http://localhost:4200
ENV SENTRY_HTTP_TRACING_ENABLED=false
ENV SENTRY_PROFILING_ENABLED=false
ENV SENTRY_POSTGRES_TRACKING_ENABLED=false
ENV DB_HOST=db
ENV DB_NAME=postgres
ENV DB_PORT=5432
ENV DB_TYPE=better-sqlite3
ENV DEMO=false
ENV DIGITALOCEAN_S3_FORCE_PATH_STYLE=false

EXPOSE ${API_PORT}

ENTRYPOINT [ "./entrypoint.prod.sh" ]

# The API. To run the pending migrations instead: `node migration.js migration:run` as the command.
CMD [ "node", "main.js" ]
