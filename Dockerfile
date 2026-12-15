# syntax=docker/dockerfile:1
# Build the public website separately from the Vault client to isolate their dependencies.
FROM node:24-bookworm-slim@sha256:987aaf3d2df4ec9686fff519d7a4f88b30843b1eed8576c14a045db49fcced96 AS website
WORKDIR /website
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY index.html tsconfig*.json vite.config.ts postcss.config.js tailwind.config.js ./
COPY src/ ./src/
COPY public/ ./public/
RUN npm run build

FROM maven:3.9.11-eclipse-temurin-21@sha256:463a1849665463254b2dd56e3a5b316f1596bc93d0571065c06ea05bb48ab8f4 AS backend
ARG COVIA_COMMIT=6a2605dba20ea06c33536c397d1749442adf775c
ENV MAVEN_OPTS="-Xmx2g -XX:ActiveProcessorCount=2"
WORKDIR /build/covia
RUN curl -fsSL "https://api.github.com/repos/covia-ai/covia/tarball/${COVIA_COMMIT}" | tar -xz --strip-components=1
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp -pl venue -am install -DskipTests -Dmaven.javadoc.skip=true
WORKDIR /build/surstor
COPY vault/backend/ ./
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp -Pvault -Dcovia.version=0.9.6 verify

FROM mcr.microsoft.com/playwright:v1.61.1-noble@sha256:cf0daee9b994042e011bc29f20cdff1a9f682a039b43fcd738f7d8a9d3bcd9d6 AS frontend
WORKDIR /work
COPY portal/encrypted/package.json portal/encrypted/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY vault/frontend/ ./vault/frontend/
COPY portal/encrypted/ ./portal/encrypted/
COPY src/analytics/ ./src/analytics/
COPY public/surstor-logo-transparent.png public/favicon.ico ./public/
COPY portal/usage-validation.js ./portal/usage-validation.js
WORKDIR /work/portal/encrypted
RUN npm run build && npm test
# Test the shared account and encryption client.
WORKDIR /work/vault/frontend
RUN npm run build && npm test

FROM eclipse-temurin:21-jre-jammy@sha256:9e5b452b9c76fa3d7bc9b641e628ac017c100159545afc1edaba3e4787480c05 AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends nginx python3 curl ca-certificates libstdc++6 \
    && rm -r /var/lib/apt/lists/* \
    && groupadd --gid 10001 surstor \
    && useradd --uid 10001 --gid 10001 --home-dir /tmp --no-create-home surstor
WORKDIR /opt/surstor
COPY --from=backend /build/surstor/surstor-node/target/surstor-node.jar ./surstor-node.jar
COPY --from=backend /build/surstor/surstor-adapter/target/*-module.jar ./modules/surstor-adapter-module.jar
COPY --from=backend /build/surstor/LICENSE ./licenses/SurStor-Memory-LICENSE
COPY --from=website /website/dist/ /usr/share/nginx/html/
COPY --from=frontend /work/portal/encrypted/dist/ /usr/share/nginx/html/vault/
COPY public/downloads/event-contract.md public/downloads/event-schema.json usage-bridge/encrypted-usage.md /usr/share/nginx/html/vault/
COPY portal/encrypted/container/nginx.conf /etc/nginx/nginx.conf
COPY portal/encrypted/container/start.py portal/encrypted/container/prices.py src/analytics/prices.json /opt/surstor/
ARG APP_VERSION
RUN test -n "$APP_VERSION" && printf '%s\n' "$APP_VERSION" > /usr/share/nginx/html/vault/version.txt
ENV APP_VERSION=$APP_VERSION JAVA_TOOL_OPTIONS="-Xmx2g -XX:ActiveProcessorCount=2 -Duser.home=/tmp"
ENV DJL_CACHE_DIR=/tmp/djl-cache DJL_OFFLINE=true RUST_FLAVOR=cpu
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["python3", "/opt/surstor/start.py"]
