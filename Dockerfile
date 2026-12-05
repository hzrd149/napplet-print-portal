# The print server with a bundled CUPS scheduler. See README.md, "Run with Docker".
ARG BUN_VERSION=1.4.5

FROM oven/bun:${BUN_VERSION}-debian AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY napplet/package.json napplet/
COPY server/package.json server/
RUN bun install --frozen-lockfile --production --linker hoisted --filter @napplet-print-portal/server

FROM oven/bun:${BUN_VERSION}-debian
# Install the full CUPS package for driverless raster conversion (rastertopwg).
RUN apt-get update \
  && apt-get install -y --no-install-recommends cups cups-ipp-utils ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY server/package.json server/tsconfig.json server/
COPY server/src server/src
COPY napplet/src/*.ts napplet/src/
COPY --chmod=755 docker/entrypoint.sh docker/
COPY --chmod=644 docker/cupsd.conf docker/cups-files.conf /etc/cups/
ENV DATA_DIR=/data NODE_ENV=production
VOLUME /data
WORKDIR /app/server
ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["serve"]
