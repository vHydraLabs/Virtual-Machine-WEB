#!/bin/bash
set -eu
mkdir -p "$RUNNER_TEMP/netcd"
cd "$RUNNER_TEMP/netcd"
cp /usr/lib/ISOLINUX/isolinux.bin .
cp /usr/lib/syslinux/modules/bios/ldlinux.c32 .
cp /boot/ipxe.lkrn ipxe.lkrn
cat > isolinux.cfg <<'CFG'
DEFAULT ethernet
PROMPT 0
TIMEOUT 1
LABEL ethernet
  KERNEL ipxe.lkrn
  APPEND dhcp && chain http://192.168.127.254:8182/boot.ipxe
CFG
export HYDRA_NETWORK_ISO="$RUNNER_TEMP/network.iso"
xorriso -as mkisofs -quiet -b isolinux.bin -no-emul-boot -boot-load-size 4 -boot-info-table -o "$HYDRA_NETWORK_ISO" .
GOBIN="$RUNNER_TEMP/bin" go install github.com/ktock/container2wasm/cmd/c2w-net@b2189feb7b80bc351ec20a9b4cdb046ad1466a5c
"$RUNNER_TEMP/bin/c2w-net" --listen-ws 127.0.0.1:9999 >"$RUNNER_TEMP/ethernet.log" 2>&1 &
gateway=$!
trap 'kill "$gateway" 2>/dev/null || true' EXIT
cd "$GITHUB_WORKSPACE"
node scripts/network-smoke.cjs || { cat "$RUNNER_TEMP/ethernet.log"; exit 1; }
