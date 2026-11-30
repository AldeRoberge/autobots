# syntax=docker/dockerfile:1
# autobots in a container. Works the same on Windows, macOS and Linux hosts (Docker Desktop or Docker Engine).
# See docs/docker.md for volumes, credentials and what does and does not work inside a container.
#
#   docker compose up -d --build      build and start (uses docker-compose.yml)
#   docker build -t autobots .        build the image alone
#
# Build arguments (all optional):
#   INSTALL_CLAUDE=true     install the Claude Code CLI (the `claude` engine)
#   INSTALL_CODEX=true      install the Codex CLI (the `codex` engine)
#   INSTALL_GH=true         install the GitHub CLI (pull requests, CI watching)
#   INSTALL_CHROMIUM=false  install Chromium for preview screenshots (adds about 300 MB)
#   EXTRA_APT_PACKAGES=""   more Debian packages your repos' checks need, e.g. "python3 python3-pip golang"
#   EXTRA_NPM_PACKAGES=""   more global npm tools, e.g. "pnpm @google/gemini-cli"

ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-bookworm-slim

ARG INSTALL_CLAUDE=true
ARG INSTALL_CODEX=true
ARG INSTALL_GH=true
ARG INSTALL_CHROMIUM=false
ARG EXTRA_APT_PACKAGES=""
ARG EXTRA_NPM_PACKAGES=""

ENV DEBIAN_FRONTEND=noninteractive

# git (required), ca-certificates and curl (downloads, provider calls), tini (clean shutdown), and the optional extras.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends git ca-certificates curl openssh-client tini ${EXTRA_APT_PACKAGES}; \
    if [ "$INSTALL_GH" = "true" ]; then \
      curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg; \
      echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list; \
      apt-get update; \
      apt-get install -y --no-install-recommends gh; \
    fi; \
    if [ "$INSTALL_CHROMIUM" = "true" ]; then apt-get install -y --no-install-recommends chromium fonts-liberation; fi; \
    rm -rf /var/lib/apt/lists/*

# Coding-agent CLIs. Each one is optional; autobots skips engines that are not installed.
RUN set -eux; \
    pkgs=""; \
    if [ "$INSTALL_CLAUDE" = "true" ]; then pkgs="$pkgs @anthropic-ai/claude-code"; fi; \
    if [ "$INSTALL_CODEX" = "true" ]; then pkgs="$pkgs @openai/codex"; fi; \
    pkgs="$pkgs ${EXTRA_NPM_PACKAGES}"; \
    if [ -n "$(echo $pkgs | tr -d ' ')" ]; then npm install -g --no-fund --no-audit $pkgs; fi; \
    npm cache clean --force

# Mounted repos belong to the host user, whose id rarely matches the container's: trust them all.
RUN git config --system safe.directory '*'

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-fund --no-audit && npm cache clean --force
COPY src ./src
COPY ui ./ui
COPY scripts/import-keys.mjs ./scripts/import-keys.mjs
COPY docker/entrypoint.sh /usr/local/bin/autobots-entrypoint
# Strip Windows line endings in case the checkout converted them, so the script runs on any host.
# `autobots` on PATH, so `docker compose exec autobots autobots doctor` works too.
RUN sed -i 's/\r$//' /usr/local/bin/autobots-entrypoint && chmod 755 /usr/local/bin/autobots-entrypoint \
 && printf '#!/bin/sh\nexec node /app/src/cli.ts "$@"\n' > /usr/local/bin/autobots && chmod 755 /usr/local/bin/autobots

# One home for every user id, so `user:` in docker-compose.yml can match the host user on Linux.
# CLI sign-ins (~/.claude, ~/.codex, ~/.config/gh) live here; docker-compose.yml keeps it in a volume.
ENV HOME=/home/autobots \
    AUTOBOTS_HOME=/data \
    AUTOBOTS_HOST=0.0.0.0 \
    AUTOBOTS_ROOTS=/repos \
    NOTIFY=off
RUN mkdir -p /home/autobots /data /repos && chmod 1777 /home/autobots /data && chown node:node /repos
USER node

EXPOSE 4790
VOLUME ["/data", "/home/autobots"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+4790+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "autobots-entrypoint"]
CMD ["up"]
