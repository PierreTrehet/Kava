#!/usr/bin/env bash
# Optional WSL entry point for the Windows checkout. Keep generated files under target.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$repo_root"
if [[ ! -f package.json || ! -f src-tauri/tauri.windows.conf.json ]]; then
  echo "Kava repository required" >&2
  exit 1
fi
if [[ "$(wslpath -w "$repo_root")" != [A-Za-z]:* ]]; then
  echo "Run this helper from the Windows checkout mounted in WSL" >&2
  exit 1
fi

powershell.exe -NoProfile -NonInteractive -Command 'npm.cmd run build:windows-installer
exit $LASTEXITCODE'
