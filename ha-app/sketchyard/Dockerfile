ARG BUILD_FROM=node:24-bookworm-slim
FROM ${BUILD_FROM}
ARG BUILD_ARCH=amd64
ARG ARDUINO_CLI_VERSION=1.6.0

# tar/bzip2/xz: unpack cores and tools; python3: some cores call it from their recipes
# (e.g. ESP8266); iputils-ping: online status
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl tar bzip2 xz-utils python3 iputils-ping \
 && rm -rf /var/lib/apt/lists/*

# arduino-cli (GPL-3.0) is installed as a separate program and only called, never linked
RUN case "${BUILD_ARCH}" in \
      amd64) A=Linux_64bit ;; \
      aarch64) A=Linux_ARM64 ;; \
      *) echo "unsupported arch ${BUILD_ARCH}" && exit 1 ;; \
    esac \
 && curl -fsSL "https://downloads.arduino.cc/arduino-cli/arduino-cli_${ARDUINO_CLI_VERSION}_${A}.tar.gz" \
    | tar -xz -C /usr/local/bin arduino-cli \
 && arduino-cli version

WORKDIR /app
# app/ is assembled by tools/pack-ha-app.mjs (built server + web UI, package files)
COPY app/ /app/
RUN npm ci --omit=dev -w server --no-audit --no-fund && npm cache clean --force

ENV NODE_ENV=production \
    SKETCHYARD_DATA=/data \
    SKETCHYARD_ARDUINO_CLI=/usr/local/bin/arduino-cli

CMD ["node", "server/dist/main.js"]
