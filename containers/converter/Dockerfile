# syntax=docker/dockerfile:1
# Build for linux/amd64 (Cloudflare Containers run amd64).
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    QT_QPA_PLATFORM=offscreen \
    QTWEBENGINE_CHROMIUM_FLAGS="--no-sandbox --disable-gpu" \
    CALIBRE_CONFIG_DIRECTORY=/tmp/calibre-config \
    HOME=/tmp

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils xdg-utils \
      python3 python3-pil img2pdf \
      djvulibre-bin unar poppler-utils \
      fonts-noto-core fonts-noto-cjk fonts-dejavu-core fontconfig \
      libegl1 libopengl0 libgl1 libglx0 libxcb-cursor0 libxkbcommon0 \
      libnss3 libxcomposite1 libxdamage1 libxrandr2 libxtst6 libxkbfile1 libfontconfig1 \
  && rm -rf /var/lib/apt/lists/*

# Pinned calibre version (see docs/DECISIONS.md).
ARG CALIBRE_VERSION=9.19.0
RUN curl -fsSL https://download.calibre-ebook.com/linux-installer.sh \
    | sh /dev/stdin install_dir=/opt version=${CALIBRE_VERSION} \
 && ln -s /opt/calibre/ebook-convert /usr/local/bin/ebook-convert \
 && ebook-convert --version

# QtWebEngine (calibre's PDF output) links against ALSA even when rendering offscreen.
# Kept as a separate layer so it doesn't invalidate the cached calibre download.
RUN apt-get update && apt-get install -y --no-install-recommends libasound2 \
  && rm -rf /var/lib/apt/lists/*
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8

RUN useradd -m -u 10001 app && mkdir -p /tmp/jobs && chown -R app /tmp
WORKDIR /srv
COPY server/ ./server/
COPY scripts/ ./scripts/
USER app
EXPOSE 8080
CMD ["node", "server/index.js"]
