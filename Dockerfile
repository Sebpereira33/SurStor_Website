# syntax=docker/dockerfile:1
# Official node:24-bookworm-slim, linux/amd64. Update the digest deliberately.
FROM node:24-bookworm-slim@sha256:987aaf3d2df4ec9686fff519d7a4f88b30843b1eed8576c14a045db49fcced96 AS base
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY index.html tsconfig*.json vite.config.ts postcss.config.js tailwind.config.js ./
COPY src/ ./src/
COPY public/ ./public/
RUN npm run build
COPY api/ ./api/
COPY server.mjs vercel.json lib-api.js lib-upload-session.js ./
COPY tests/ ./tests/
COPY supabase/migrations/ ./supabase/migrations/
RUN node --test --test-concurrency=1 tests/*.test.mjs

FROM base AS runtime
ARG APP_VERSION
ENV NODE_ENV=production APP_VERSION=${APP_VERSION} HOME=/tmp
COPY --from=build /app/dist/ ./dist/
COPY --from=build /app/api/ ./api/
COPY --from=build /app/package.json /app/server.mjs /app/vercel.json /app/lib-api.js /app/lib-upload-session.js ./
USER 10001:10001
EXPOSE 8080
CMD ["node", "server.mjs"]
