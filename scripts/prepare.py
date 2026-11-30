"""Fetch the upstream QEMU WebAssembly binary pinned by its Git object ID."""
import hashlib
import html
import shutil
import subprocess
import sys
from pathlib import Path
import urllib.request

repo = "https://raw.githubusercontent.com/ktock/qemu-wasm-demo-images"
revision = "b7c549b5e6f4c376f76483a03e983214421434ad"
name = "qemu-system-x86_64.wasm"
root = Path(__file__).resolve().parents[1]
output = root / "dist"
output.mkdir(exist_ok=True)
for entry in ["disk-worker.mjs", "disk-panel.mjs", "display-controls.mjs", "network.html", "mac.html", "index.html", "creditos.html", "style.css", "web-theme.css", "app.js", "isolation-sw.js",
              "shared-video.mjs", "vm.mjs", "memory.mjs", "iso-boot.mjs", "profiles.mjs", "locale.mjs", "credits.mjs", "vga.mjs", "video.mjs", "monitor.mjs", "storage.mjs", "_headers", ".nojekyll"]:
    shutil.copy2(root / entry, output / entry)
# Serve the profile image from Pages alongside the isolated console.
avatar_url = "https://avatars.githubusercontent.com/u/359915261?v=4&s=320"
with urllib.request.urlopen(avatar_url, timeout=30) as response:
    avatar = response.read()
if avatar.startswith(b"\x89PNG\r\n\x1a\n"):
    extension = "png"
elif avatar.startswith(b"\xff\xd8\xff"):
    extension = "jpg"
elif avatar.startswith((b"GIF87a", b"GIF89a")):
    extension = "gif"
elif avatar.startswith(b"RIFF") and avatar[8:12] == b"WEBP":
    extension = "webp"
else:
    raise ValueError("Unrecognized GitHub avatar image format")
logo = f"hydra-labs-{hashlib.sha256(avatar).hexdigest()[:12]}.{extension}"
(output / logo).write_bytes(avatar)
index = output / "index.html"
index.write_text(index.read_text().replace(html.escape(avatar_url), "./" + logo))

for directory in ["runtime", "rom", "licenses"]:
    shutil.copytree(root / directory, output / directory, dirs_exist_ok=True)
target = output / "runtime" / name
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

subprocess.run([sys.executable,str(root/"scripts/package_mac.py")],check=True)
