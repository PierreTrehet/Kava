#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -eq 0 ]]; then
  SUDO=""
else
  SUDO="sudo"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd -P)"
cd "$REPO_ROOT"
case "$(uname -m)" in
  x86_64)
    platform=linux-x64
    asset=yt-dlp_linux
    digest=57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a
    ;;
  aarch64)
    platform=linux-arm64
    asset=yt-dlp_linux_aarch64
    digest=13bfe554bc33a4c476a57f95484ddc3003a67d57381002ce2193005b84cbb81a
    ;;
  *) echo "Unsupported WSL architecture" >&2; exit 1 ;;
esac

APT_PACKAGES=(
  build-essential
  pkg-config
  curl
  libgtk-3-dev
  libwebkit2gtk-4.1-dev
  libayatana-appindicator3-dev
  librsvg2-dev
  libxdo-dev
  libssl-dev
  ca-certificates
  ffmpeg
  gstreamer1.0-libav
  gstreamer1.0-plugins-bad
  gstreamer1.0-plugins-base
  gstreamer1.0-plugins-good
  gstreamer1.0-plugins-ugly
)

echo "[setup] Updating apt repositories"
${SUDO} apt-get update

echo "[setup] Installing system dependencies"
${SUDO} apt-get install -y "${APT_PACKAGES[@]}"

# Tauri 2 uses WebKitGTK 4.1 directly. Do not alter system library links.
dest="src-tauri/resources/bin/$platform"
mkdir -p "$dest"
if [[ ! -f "$dest/yt-dlp" ]]; then
  tmp="$(mktemp "$dest/.yt-dlp.XXXXXXXX")"
  trap 'rm -f -- "$tmp"' EXIT
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 180 \
    "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/$asset" -o "$tmp"
  printf '%s  %s\n' "$digest" "$tmp" | sha256sum --check -
  chmod 755 "$tmp"
  mv --no-clobber "$tmp" "$dest/yt-dlp"
fi
printf '%s  %s\n' "$digest" "$dest/yt-dlp" | sha256sum --check -
"$dest/yt-dlp" --ignore-config --no-plugin-dirs --version

if ! command -v cargo >/dev/null 2>&1; then
  echo "[setup] Install the Rust toolchain from https://rustup.rs/ before running cargo test."
else
  cargo --version
fi
