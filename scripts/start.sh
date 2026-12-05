#!/bin/sh
set -eu

project=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
if ! (node -e 'process.exit(+process.versions.node.split(".")[0] < 22)' && command -v npm) >/dev/null 2>&1; then
  case "$(uname -s)" in
    Darwin) platform=darwin ;;
    Linux) platform=linux ;;
    *) printf 'Install Node.js 22+ from https://nodejs.org/.\n' >&2; exit 1 ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) architecture=x64 ;;
    arm64 | aarch64) architecture=arm64 ;;
    *) printf 'Install Node.js 22+ from https://nodejs.org/.\n' >&2; exit 1 ;;
  esac
  tools="$project/runtime/tools"
  mkdir -p "$tools"
  for executable in "$tools"/node-v*-"$platform"-"$architecture"/bin/node; do
    if [ -x "$executable" ]; then
      export PATH="$(dirname -- "$executable"):$PATH"
      break
    fi
  done
  if ! (node -e 'process.exit(+process.versions.node.split(".")[0] < 22)' && command -v npm) >/dev/null 2>&1; then
    printf 'Downloading a portable Node.js runtime for this folder...\n'
    release=https://nodejs.org/dist/latest-v24.x/
    index=$(curl -fsSL --max-time 40 "${release}SHASUMS256.txt")
    entry=$(printf '%s\n' "$index" | awk -v suffix="-$platform-$architecture.tar.gz" 'index($2, suffix) == length($2) - length(suffix) + 1 && $2 ~ /^node-v24\./ { print $1, $2 }')
    checksum=$(printf '%s\n' "$entry" | awk '{print $1}')
    archive=$(printf '%s\n' "$entry" | awk '{print $2}')
    [ -n "$archive" ] || { printf 'No portable Node.js archive for this system.\n' >&2; exit 1; }
    temporary=$(mktemp "$tools/node.XXXXXXXX")
    trap 'rm -f "$temporary"' EXIT HUP INT TERM
    curl -fsSL --max-time 180 "${release}$archive" -o "$temporary"
    if command -v sha256sum >/dev/null 2>&1; then
      actual=$(sha256sum "$temporary" | awk '{print $1}')
    else
      actual=$(shasum -a 256 "$temporary" | awk '{print $1}')
    fi
    [ "$checksum" = "$actual" ] || { printf 'Node.js download failed its SHA-256 check.\n' >&2; exit 1; }
    tar -xzf "$temporary" -C "$tools"
    export PATH="$tools/${archive%.tar.gz}/bin:$PATH"
    rm -f "$temporary"
    trap - EXIT HUP INT TERM
  fi
fi

cd "$project"
exec node scripts/launch.js "$@"
