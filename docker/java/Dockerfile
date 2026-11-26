# syntax=docker/dockerfile:1
#
# Next-Exam programming mode – Java image
#
# base image + Temurin JDK 21 + Gradle + Red Hat Java / Java Debugger
# extensions (Open VSX, license-clean). Everything is installed at build time;
# the running container has no network.

ARG BASE_IMAGE=nextexam/base:dev

FROM eclipse-temurin:21-jdk AS jdk

FROM debian:trixie-slim AS gradle
ARG GRADLE_VERSION=9.9.2
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl unzip \
 && curl -fsSL -o /tmp/gradle.zip \
      "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" \
 && unzip -q /tmp/gradle.zip -d /opt \
 && mv "/opt/gradle-${GRADLE_VERSION}" /opt/gradle

FROM ${BASE_IMAGE}

ARG REDHAT_JAVA_VERSION=1.58.0
ARG JAVA_DEBUG_VERSION=0.60.0

USER root

COPY --from=jdk /opt/java/openjdk /opt/java/openjdk
COPY --from=gradle /opt/gradle /opt/gradle

ENV JAVA_HOME=/opt/java/openjdk \
    GRADLE_HOME=/opt/gradle \
    PATH=/opt/java/openjdk/bin:/opt/gradle/bin:$PATH

# Install the extensions from Open VSX (code-server's default gallery) into the
# shared, read-only extensions dir. The platform-specific redhat.java build is
# selected automatically.
RUN code-server \
      --user-data-dir /tmp/cs-build \
      --extensions-dir /opt/code-server/extensions \
      --install-extension "redhat.java@${REDHAT_JAVA_VERSION}" \
      --install-extension "vscjava.vscode-java-debug@${JAVA_DEBUG_VERSION}" \
 && rm -rf /tmp/cs-build \
 && chmod -R a+rX /opt/code-server/extensions

COPY settings.d/ /opt/nextexam/settings.d/

USER 1000:1000
