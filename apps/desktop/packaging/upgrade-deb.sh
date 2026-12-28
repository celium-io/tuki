#!/bin/sh
# Keep FPM's normal postinst on upgrades too. --before-upgrade replaces it with a dispatcher.
[ "$1" = upgrade ] || exit 0
# Older desktop packages registered the CLI name. Keep unrelated alternatives and files.
if [ "$(readlink /usr/bin/tuki)" = /opt/Tuki/tuki ]; then
  rm /usr/bin/tuki
elif update-alternatives --list tuki 2>/dev/null | grep -Fxq /opt/Tuki/tuki; then
  update-alternatives --remove tuki /opt/Tuki/tuki
fi
