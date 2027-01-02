#!/bin/sh
# AppImage mounts the payload at a temporary path on each launch.
set -eu
root=$(dirname "$(readlink -f "$0")")
# AppRun may prepend a Chromium sandbox option before our arguments.
if [ "${1-}" = --no-sandbox ] && [ "${2-}" = --cli ]; then shift; fi
if [ "${1-}" = --cli ]; then
  shift
  exec "$root/resources/bin/tuki" "$@"
fi
exec "$root/tuki-electron" "$@"
