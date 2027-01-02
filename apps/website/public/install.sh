#!/bin/sh
# Install a new desktop or CLI nightly for this user. Never replace an existing install.
# Parse the entire installer before running a streamed download.
(
set -eu

fail() { echo "$*" >&2; exit 1; }

install_tuki() {
  case "$#:${1-}" in
    0:) kind=desktop ;;
    1:--headless|1:--cli) kind=cli ;;
    *) fail "Usage: sh install.sh [--headless]" ;;
  esac
  case "$(uname -sm)" in
    'Linux x86_64') platform=linux-x64 ;;
    'Darwin arm64') platform=darwin-arm64 ;;
    *) fail "Use Linux x64 or a native Apple silicon terminal." ;;
  esac
  bin="$HOME/.local/bin"
  case "$kind:$platform" in
    cli:*) target="$HOME/.local/share/tuki-cli"; command="$bin/tuki" ;;
    desktop:linux-x64) target="$bin/tuki-desktop"; command="$target" ;;
    desktop:darwin-arm64) target="$HOME/Applications/Tuki.app"; command="$target" ;;
  esac
  for file in "$target" "$command"; do
    if [ -e "$file" ] || [ -L "$file" ]; then
      fail "$file already exists. See https://docs.tuki.run/nightly for updates."
    fi
  done

  command -v python3 >/dev/null || fail "Install Python 3 or use https://tuki.run/downloads"
  staging="$HOME"
  if [ "$kind:$platform" = desktop:linux-x64 ]; then
    # Publish the verified AppImage with a hard link on the destination filesystem.
    mkdir -p "$bin"
    staging="$bin"
  fi
  work=$(mktemp -d "$staging/.tuki-install.XXXXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  fetch() {
    curl -fLsS --proto '=https' --connect-timeout 15 -o "$work/$1" "$2"
  }
  fetch releases 'https://api.github.com/repos/celium-io/tuki/releases?per_page=10'
  release=$(python3 -I -c '
import json, re, sys
for r in json.load(sys.stdin):
    if (r.get("draft") is False and r.get("prerelease") is True and r.get("immutable") is True
            and re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+(?:\.[0-9]+)?", r["tag_name"])):
        bundled = "Desktop includes the Tuki CLI." in (r.get("body") or "")
        print(r["tag_name"], "bundled" if bundled else "legacy")
        break
else:
    sys.exit("No immutable Tuki nightly found.")
' < "$work/releases")
  tag=${release% *}
  version=${tag#v}
  case "$kind:$platform" in
    cli:*) name="Tuki-CLI-$version-$platform.zip" ;;
    desktop:linux-x64) name="Tuki-$version-linux-x86_64.AppImage" ;;
    desktop:darwin-arm64) name="Tuki-$version-mac-arm64.zip" ;;
  esac
  url="https://github.com/celium-io/tuki/releases/download/$tag"
  echo "Downloading $name"
  fetch SHA256SUMS "$url/SHA256SUMS"
  expected=$(awk -v name="$name" 'NF == 2 && $2 == name { print $1 }' "$work/SHA256SUMS")
  [ "${#expected}" = 64 ] || fail "Missing or ambiguous checksum for $name."
  fetch "$name" "$url/$name"
  if [ "$platform" = linux-x64 ]; then
    actual=$(sha256sum < "$work/$name")
  else
    actual=$(shasum -a 256 < "$work/$name")
  fi
  [ "${actual%% *}" = "$expected" ] || fail "Checksum mismatch for $name."
  case "$kind:$platform" in
    cli:*)
      unzip -q "$work/$name" -d "$work/cli"
      chmod +x "$work/cli/tuki" "$work/cli/server/tuki-server" "$work/cli/runtime/node"
      mkdir -p "$bin" "$HOME/.local/share"
      # Reserve a new directory even if another install finished during the download.
      mkdir "$target"
      mv "$work/cli/"* "$target/"
      if [ -e "$command" ] || [ -L "$command" ]; then fail "$command already exists."; fi
      ln -s "$target/tuki" "$command"
      ;;
    desktop:linux-x64)
      chmod +x "$work/$name"
      python3 -I -c 'import os, sys; os.link(sys.argv[1], sys.argv[2])' "$work/$name" "$target"
      ;;
    desktop:darwin-arm64)
      ditto -x -k "$work/$name" "$work/app"
      mkdir -p "$HOME/Applications"
      mkdir "$target"
      mv "$work/app/Tuki.app/"* "$target/"
      ;;
  esac
  echo "Installed $command"
  if [ "$kind" = desktop ]; then
    if [ "${release#* }" = legacy ]; then
      echo "This earlier desktop nightly needs a separate CLI. See https://tuki.run/downloads"
      return
    fi
    mkdir -p "$bin"
    if [ -e "$bin/tuki" ] || [ -L "$bin/tuki" ]; then
      echo "Keeping your existing $bin/tuki."
    elif [ "$platform" = linux-x64 ]; then
      printf '%s\n' '#!/bin/sh' 'exec "$HOME/.local/bin/tuki-desktop" --cli "$@"' > "$work/tuki"
      chmod +x "$work/tuki"
      python3 -I -c 'import os, sys; os.link(sys.argv[1], sys.argv[2])' "$work/tuki" "$bin/tuki"
    elif [ -f "$target/Contents/Resources/bin/tuki" ]; then
      ln -s "$target/Contents/Resources/bin/tuki" "$bin/tuki"
    fi
  fi
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) echo 'Add this to your shell profile: export PATH="$HOME/.local/bin:$PATH"' ;;
  esac
}

install_tuki "$@"
)
