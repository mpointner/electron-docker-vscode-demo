# syntax=docker/dockerfile:1
#
# Next-Exam programming mode – base image
#
# Contains code-server (Code-OSS based VS Code in the browser), socat for the
# docker-exec tunnel, a non-root "student" user and the lockdown settings that
# are shared by every language image.
#
# code-server listens ONLY on a Unix socket (/run/code-server/code-server.sock).
# The container is started with `network_mode: none`; the Electron main process
# reaches the socket through `docker exec <ctr> socat - UNIX-CONNECT:<socket>`.

FROM debian:trixie-slim

ARG CODE_SERVER_VERSION=4.146.0
ARG TARGETARCH

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl socat git procps less nano \
 && curl -fsSL -o /tmp/code-server.deb \
      "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server_${CODE_SERVER_VERSION}_${TARGETARCH}.deb" \
 && apt-get install -y --no-install-recommends /tmp/code-server.deb \
 && rm -rf /tmp/code-server.deb /var/lib/apt/lists/*

# Non-root user. Its home is replaced by a tmpfs at runtime (read-only root fs).
RUN groupadd --gid 1000 student \
 && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash student

# Extensions are baked into the image (read-only at runtime, no marketplace).
# Language images install their extensions into this directory.
RUN mkdir -p /opt/code-server/extensions /opt/nextexam/settings.d

# Lockdown settings. Every *.json in settings.d is merged (in file-name order)
# into the code-server "Machine" settings at container start.
COPY settings.d/ /opt/nextexam/settings.d/
COPY entrypoint.sh /usr/local/bin/nextexam-entrypoint
# (strip CRLF in case the repo was checked out on Windows with autocrlf)
RUN sed -i 's/\r$//' /usr/local/bin/nextexam-entrypoint \
 && chmod 0755 /usr/local/bin/nextexam-entrypoint

ENV NEXTEXAM_SOCKET=/run/code-server/code-server.sock \
    NEXTEXAM_WORKSPACE=/workspace

USER 1000:1000
WORKDIR /workspace

HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=12 \
  CMD test -S "$NEXTEXAM_SOCKET" || exit 1

ENTRYPOINT ["/usr/local/bin/nextexam-entrypoint"]
