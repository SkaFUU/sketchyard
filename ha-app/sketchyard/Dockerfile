# One image for both: the Home Assistant app (Supervisor builds it, passes BUILD_ARCH) and the
# standalone Docker image on GHCR (docker buildx, passes TARGETARCH) – same app, same steps.
# Fixed base, not BUILD_FROM: the Supervisor may hand in its Alpine base image, but the toolchains
# arduino-cli downloads are glibc binaries → Debian with Node.js
FROM node:24-bookworm-slim
ARG BUILD_ARCH
ARG TARGETARCH
ARG ARDUINO_CLI_VERSION=1.6.0
LABEL org.opencontainers.image.source="https://github.com/SkaFUU/sketchyard" \
      org.opencontainers.image.description="Sketchyard – ESPHome-style device management with Arduino C++" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

# tar/bzip2/xz: unpack cores and tools; python3: some cores call it from their recipes
# (e.g. ESP8266); iputils-ping: online status
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl tar bzip2 xz-utils python3 iputils-ping \
 && rm -rf /var/lib/apt/lists/*

# arduino-cli (GPL-3.0) is installed as a separate program and only called, never linked
RUN ARCH="${BUILD_ARCH:-${TARGETARCH:-amd64}}" \
 && case "${ARCH}" in \
      amd64) A=Linux_64bit ;; \
      aarch64|arm64) A=Linux_ARM64 ;; \
      *) echo "unsupported arch ${ARCH}" && exit 1 ;; \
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

# SKETCHYARD_AUTH/_DOCKER only take effect without Home Assistant (no SUPERVISOR_TOKEN):
# then the app has its own sign-in instead of the HA ingress
ENV NODE_ENV=production \
    SKETCHYARD_DATA=/data \
    SKETCHYARD_ARDUINO_CLI=/usr/local/bin/arduino-cli \
    SKETCHYARD_AUTH=1 \
    SKETCHYARD_DOCKER=1

EXPOSE 6062
CMD ["node", "server/dist/main.js"]
