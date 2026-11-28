"""Fetch the upstream QEMU WebAssembly binary pinned by its Git object ID."""
import hashlib
from pathlib import Path
import urllib.request

repo = "https://raw.githubusercontent.com/ktock/qemu-wasm-demo-images"
revision = "b7c549b5e6f4c376f76483a03e983214421434ad"
name = "qemu-system-x86_64.wasm"
target = Path(__file__).resolve().parents[1] / "public/runtime" / name
expected = "fef74e9681c75a5828c071c69069a1e82dc61dd5"


def valid(data):
    return len(data) == 40799480 and hashlib.sha1(
        f"blob {len(data)}\0".encode() + data
    ).hexdigest() == expected


if not target.exists() or not valid(target.read_bytes()):
    with urllib.request.urlopen(f"{repo}/{revision}/alpine-x86_64/{name}", timeout=120) as response:
        data = response.read()
    if not valid(data):
        raise ValueError("El motor descargado no coincide con el binario fijado")
    target.write_bytes(data)
