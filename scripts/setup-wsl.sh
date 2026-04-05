#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -eq 0 ]]; then
  SUDO=""
else
  SUDO="sudo"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd -P)"
YTDLP_TARGET="${REPO_ROOT}/src-tauri/resources/bin/linux-x64/yt-dlp"
YTDLP_URL="https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"

APT_PACKAGES=(
  build-essential
  pkg-config
  curl
  libssl-dev
  libgtk-3-dev
  libwebkit2gtk-4.1-dev
  libayatana-appindicator3-dev
  librsvg2-dev
  libsoup2.4-dev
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

install_yt_dlp_release() {
  local target="$1"
  local url="$2"
  local parent
  parent="$(dirname "${target}")"
  mkdir -p "${parent}"

  echo "[setup] Downloading latest yt-dlp"
  curl -L "${url}" -o "${target}.tmp"
  chmod +x "${target}.tmp"
  mv "${target}.tmp" "${target}"

  local version
  version="$("${target}" --version 2>/dev/null || echo "unknown")"
  echo "[setup] yt-dlp version: ${version}"
}

install_yt_dlp_release "${YTDLP_TARGET}" "${YTDLP_URL}"

if ! command -v cargo >/dev/null 2>&1; then
  echo "[setup] Installing Rust toolchain via rustup"
  curl https://sh.rustup.rs -sSf | sh -s -- -y
else
  echo "[setup] Rust toolchain already present"
fi

if [[ -f "${HOME}/.cargo/env" ]]; then
  # shellcheck disable=SC1090
  source "${HOME}/.cargo/env"
fi

PKGCONFIG_DIR="/usr/lib/x86_64-linux-gnu/pkgconfig"
LIB_DIR="/usr/lib/x86_64-linux-gnu"

link_pkgconfig() {
  local target="$1"
  local link_name="$2"
  if [[ -e "${PKGCONFIG_DIR}/${link_name}" ]]; then
    return
  fi
  if [[ -e "${PKGCONFIG_DIR}/${target}" ]]; then
    echo "[setup] Linking ${link_name} -> ${target}"
    ${SUDO} ln -sf "${PKGCONFIG_DIR}/${target}" "${PKGCONFIG_DIR}/${link_name}"
  else
    echo "[setup] Warning: missing pkg-config target ${target}" >&2
  fi
}

link_library() {
  local target="$1"
  local link_name="$2"
  if [[ -e "${LIB_DIR}/${link_name}" ]]; then
    return
  fi
  if [[ -e "${LIB_DIR}/${target}" ]]; then
    echo "[setup] Linking ${link_name} -> ${target}"
    ${SUDO} ln -sf "${LIB_DIR}/${target}" "${LIB_DIR}/${link_name}"
  else
    echo "[setup] Warning: missing library target ${target}" >&2
  fi
}

link_pkgconfig "javascriptcoregtk-4.1.pc" "javascriptcoregtk-4.0.pc"
link_pkgconfig "webkit2gtk-4.1.pc" "webkit2gtk-4.0.pc"
link_pkgconfig "webkit2gtk-web-extension-4.1.pc" "webkit2gtk-web-extension-4.0.pc"

link_library "libjavascriptcoregtk-4.1.so" "libjavascriptcoregtk-4.0.so"
link_library "libjavascriptcoregtk-4.1.so.0" "libjavascriptcoregtk-4.0.so.0"
link_library "libwebkit2gtk-4.1.so" "libwebkit2gtk-4.0.so"
link_library "libwebkit2gtk-4.1.so.0" "libwebkit2gtk-4.0.so.0"

echo "[setup] Done. Reload your shell or run 'source \"${HOME}/.cargo/env\"' before using cargo."
