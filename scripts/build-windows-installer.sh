#!/usr/bin/env bash

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
windows_repo_root="$(wslpath -w "$repo_root")"
bundle_dir="$repo_root/src-tauri/target/release/bundle/nsis"

cmd.exe /C "cd /d ${windows_repo_root} && set PATH=D:\;C:\Users\pierr\.cargo\bin;%PATH% && D:\npx.cmd tauri build"

installer_path="$(
  find "$bundle_dir" -maxdepth 1 -type f -name '*.exe' -printf '%T@ %p\n' \
    | sort -nr \
    | head -n1 \
    | cut -d' ' -f2-
)"

if [[ -z "$installer_path" ]]; then
  echo "No NSIS installer was generated in $bundle_dir" >&2
  exit 1
fi

installer_name="$(basename "$installer_path")"
destination_path="$repo_root/$installer_name"

cp -f "$installer_path" "$destination_path"

printf 'Windows installer copied to %s\n' "$destination_path"
