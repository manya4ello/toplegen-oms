FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293 AS antiword-build
RUN apk add --no-cache build-base patch
WORKDIR /build
# Debian 0.37-18, including all ten published patches. Preserve the exact
# corresponding source and license in the product image (GPL-2-or-later).
RUN wget -q https://deb.debian.org/debian/pool/main/a/antiword/antiword_0.37.orig.tar.gz \
    && wget -q https://deb.debian.org/debian/pool/main/a/antiword/antiword_0.37-18.debian.tar.xz \
    && wget -q https://deb.debian.org/debian/pool/main/a/antiword/antiword_0.37-18.dsc \
    && printf '%s\n' \
      '4415e79d9f4c8d282a1cffbdaffe7ec0178982b9608e79bfd18561234a43e0cc  antiword_0.37.orig.tar.gz' \
      '1f4ea3e79742584114d9d03d7457d8945b790f4bfec5abc09b4b02c13861c933  antiword_0.37-18.debian.tar.xz' \
      '7d13c2b780d8686b516a2084bcbae759ea8c1ac898e20bb41d3af8d6263c43dd  antiword_0.37-18.dsc' | sha256sum -c - \
    && tar -xzf antiword_0.37.orig.tar.gz \
    && tar -xJf antiword_0.37-18.debian.tar.xz -C antiword-0.37
WORKDIR /build/antiword-0.37
COPY scripts/deployment/antiword-xml-separators.patch /build/antiword-xml-separators.patch
RUN printf '%s\n' 'cba1ab946005f82ad2a9755f6743099749b40619cb05203c58302546e2b21a2a  /build/antiword-xml-separators.patch' | sha256sum -c - \
    && while IFS= read -r patch_name; do \
      case "$patch_name" in ''|'#'*) continue ;; esac; \
      patch --batch --fuzz=0 -p1 < "debian/patches/$patch_name" || exit 1; \
    done < debian/patches/series \
    && patch --batch --fuzz=0 -p1 < /build/antiword-xml-separators.patch \
    && make -f Makefile.Linux antiword CC=gcc LD=gcc \
      CFLAGS='-std=gnu89 -O2 -DNDEBUG -D_FILE_OFFSET_BITS=64 -Wall -Wno-unused-but-set-variable -fstack-protector-strong' \
      LDFLAGS='-Wl,-z,relro,-z,now' \
    && mkdir -p /out/bin /out/share/antiword /out/share/doc/antiword /out/source/antiword \
    && cp antiword /out/bin/antiword \
    && chmod 755 /out/bin/antiword \
    && cp Resources/UTF-8.txt /out/share/antiword/ \
    && cp Docs/COPYING debian/copyright debian/changelog debian/patches/series /out/share/doc/antiword/ \
    && cp /build/antiword_0.37.orig.tar.gz /build/antiword_0.37-18.debian.tar.xz /build/antiword_0.37-18.dsc /build/antiword-xml-separators.patch /out/source/antiword/ \
    && cp debian/patches/series /out/share/doc/antiword/applied-patches.txt \
    && printf '%s\n' 'antiword-xml-separators.patch (Toplegen XML semantic separators v2; applied last)' >> /out/share/doc/antiword/applied-patches.txt \
    && printf '%s\n' 'Debian antiword 0.37-18 + Toplegen XML semantic separators v2; GPL-2-or-later' > /out/share/doc/antiword/build-identity.txt \
    && (cd /out/source/antiword && sha256sum antiword-xml-separators.patch) > /out/share/doc/antiword/local-patch-sha256.txt \
    && sha256sum /out/bin/antiword /out/share/antiword/UTF-8.txt > /out/share/doc/antiword/build-sha256.txt \
    && apk info -v | sort > /out/share/doc/antiword/build-apk-versions.txt \
    && gcc --version > /out/share/doc/antiword/build-compiler.txt \
    && find /out -type d -exec chmod 755 {} + \
    && find /out/share /out/source -type f -exec chmod 644 {} +

FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293 AS builder
WORKDIR /app

RUN npm install -g pnpm@10.16.0

# Install dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY apps/api/package.json ./apps/api/
COPY packages/mcp/package.json ./packages/mcp/
# The API image installs only the API and MCP workspaces, so the root patch for
# next (a web-only dependency) has nothing to apply to here; pnpm would refuse.
RUN pnpm install --config.allow-unused-patches=true

# Build
COPY tsconfig.base.json ./
COPY docs/ ./docs/
COPY scripts/deployment/migrate.mjs ./scripts/deployment/migrate.mjs
COPY scripts/deployment/erasure-replay.mjs ./scripts/deployment/erasure-replay.mjs
COPY scripts/deployment/pii-journal-admin.mjs ./scripts/deployment/pii-journal-admin.mjs
COPY scripts/deployment/pdf-sandbox-smoke.mjs ./scripts/deployment/pdf-sandbox-smoke.mjs
COPY scripts/deployment/malware-scan-smoke.mjs ./scripts/deployment/malware-scan-smoke.mjs
COPY apps/api ./apps/api
COPY packages/mcp ./packages/mcp
RUN pnpm --filter @toplegen/api exec prisma generate
RUN pnpm --filter @toplegen/mcp build
RUN NODE_OPTIONS="--max-old-space-size=4096" pnpm --filter @toplegen/api build

# Runtime image
FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293
WORKDIR /app
RUN apk add --no-cache openssh-client

COPY --from=antiword-build /out/bin/antiword /usr/local/bin/antiword
COPY --from=antiword-build /out/share/antiword /usr/share/antiword
COPY --from=antiword-build /out/share/doc/antiword /usr/share/doc/antiword
COPY --from=antiword-build /out/source/antiword /usr/local/src/antiword

LABEL io.toplegen.supplier-evidence-malware-gate="v1"
LABEL io.toplegen.email-security-boundary="v1"
LABEL io.toplegen.remote-mcp="v1"

COPY --from=builder /app/package.json ./
COPY --from=builder /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/apps/api/prisma ./apps/api/prisma
COPY --from=builder /app/apps/api/package.json ./apps/api/
COPY --from=builder /app/packages/mcp/dist ./packages/mcp/dist
COPY --from=builder /app/packages/mcp/node_modules ./packages/mcp/node_modules
COPY --from=builder /app/packages/mcp/package.json ./packages/mcp/
COPY --from=builder /app/docs /app/docs
COPY --from=builder /app/scripts/deployment/migrate.mjs /app/scripts/deployment/migrate.mjs
COPY --from=builder /app/scripts/deployment/erasure-replay.mjs /app/scripts/deployment/erasure-replay.mjs
COPY --from=builder /app/scripts/deployment/pii-journal-admin.mjs /app/scripts/deployment/pii-journal-admin.mjs
COPY --from=builder /app/scripts/deployment/pdf-sandbox-smoke.mjs /app/scripts/deployment/pdf-sandbox-smoke.mjs
COPY --from=builder /app/apps/api/test/fixtures/bug167-upload-compat/legacy.doc /app/scripts/deployment/fixtures/legacy.doc
RUN chmod 0755 /app/scripts/deployment/fixtures \
    && chmod 0644 /app/scripts/deployment/fixtures/legacy.doc
COPY --from=builder /app/scripts/deployment/malware-scan-smoke.mjs /app/scripts/deployment/malware-scan-smoke.mjs

WORKDIR /app/apps/api

ENV PORT=3001
ENV NODE_ENV=production

EXPOSE 3001

CMD ["node", "dist/main"]
