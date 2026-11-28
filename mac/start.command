#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v python3 >/dev/null || ! command -v qemu-system-x86_64 >/dev/null; then
  echo 'Install QEMU and Python with Homebrew: brew install qemu python'
  echo 'For the Windows 11 profile also run: brew install swtpm'
  exit 1
fi
exec python3 maquina.py
