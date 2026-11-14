FROM node:20-alpine AS builder
WORKDIR /app

RUN npm install -g pnpm@10.16.0

# Install dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY apps/web/package.json ./apps/web/
RUN pnpm install

# Build
COPY tsconfig.base.json ./
COPY apps/web ./apps/web
COPY docs/ ./docs/
ENV NEXT_TELEMETRY_DISABLED=1

RUN pnpm --filter @toplegen/web build

# Runtime image
FROM node:20-alpine
WORKDIR /app/apps/web

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/docs /app/docs

EXPOSE 3000

CMD ["node", "apps/web/server.js"]
