#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v python3 >/dev/null || ! command -v qemu-system-x86_64 >/dev/null; then
  echo 'Install QEMU and Python with Homebrew: brew install qemu python'
  echo 'For the Windows 11 profile also run: brew install swtpm'
  exit 1
fi
# Compile the optional tile encoder for the CPU running this launcher.
if [ ! -f native/damage.dylib ] && command -v clang >/dev/null && xcode-select -p >/dev/null 2>&1; then
  if build=$(mktemp -d "./native/build.XXXXXXXX"); then
    if clang -O3 -dynamiclib native/damage.c -o "$build/damage.dylib"; then
      mv -f "$build/damage.dylib" native/damage.dylib
    fi
    rm -f "$build/damage.dylib"
    rmdir "$build"
  fi
fi
exec python3 maquina.py
