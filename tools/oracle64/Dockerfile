# The LP64 reference for src/env/x11.js's XLIB_LP64 table (tools/gate-x11-abi.mjs, its 64-bit half):
# an amd64 gcc against Debian bookworm's own Xlib, XShm and GLX headers, which is what an x86-64
# program MIRAGE runs was compiled against. Only compiles and runs a layout probe; nothing is linked.
#
#   docker build --platform linux/amd64 -t prism-oracle64 tools/oracle64
FROM --platform=linux/amd64 debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      gcc libc6-dev libx11-dev libxext-dev libgl-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /work
