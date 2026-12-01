# Fixed base, not BUILD_FROM: the Supervisor may hand in its Alpine base image, but the toolchains
# arduino-cli downloads are glibc binaries → Debian with Node.js
FROM node:24-bookworm-slim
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

# The built app (server + web UI, package files) comes either from app/ next to this file
# (local install, assembled by tools/pack-ha-app.mjs) or from the GitHub release of this version
ARG BUILD_VERSION
ARG APP_URL=https://github.com/SkaFUU/sketchyard/releases/download
COPY . /tmp/addon
RUN if [ -f /tmp/addon/app/package.json ]; then mv /tmp/addon/app /app; \
    else mkdir /app && curl -fsSL "${APP_URL}/v${BUILD_VERSION}/sketchyard-app-${BUILD_VERSION}.tar.gz" | tar -xz -C /app; fi \
 && rm -rf /tmp/addon

WORKDIR /app
RUN npm ci --omit=dev -w server --no-audit --no-fund && npm cache clean --force

ENV NODE_ENV=production \
    SKETCHYARD_DATA=/data \
    SKETCHYARD_ARDUINO_CLI=/usr/local/bin/arduino-cli

CMD ["node", "server/dist/main.js"]
