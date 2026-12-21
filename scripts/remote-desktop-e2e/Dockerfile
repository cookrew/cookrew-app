# The Linux machines of the remote desktop fixture (scripts/remote-desktop-e2e.ts):
# an X display for the official native app, and nothing of Cookrew itself, which
# is mounted read-only from the release archive under test.
FROM --platform=linux/amd64 ubuntu:24.04
RUN DEBIAN_FRONTEND=noninteractive apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      xvfb xauth x11-apps x11-utils libgtk-3-0t64 libwebkit2gtk-4.1-0 dbus-x11 curl ca-certificates fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
