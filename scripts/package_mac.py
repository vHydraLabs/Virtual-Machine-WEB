"""Create the local QEMU launcher with only the files it needs."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import sys

root=Path(__file__).resolve().parents[1]
files=["native/damage.c","Start Hydra.command","maquina.py","disks.py","firmware.py","display.py","scanout.py",
       "index.html","app.js","gpu.js","video-codec.js","video-worker.js"]
out=Path(sys.argv[1]) if len(sys.argv)>1 else root/"dist/Hydra-Labs-Mac.zip"
out.parent.mkdir(parents=True,exist_ok=True)
with ZipFile(out,"w") as archive:
    for name in [*files,"display-controls.mjs","disk-panel.mjs","locale.mjs","style.css"]:
        source=(root/"mac" if name in files else root)/("start.command" if name=="Start Hydra.command" else name)
        info=ZipInfo("Hydra Labs Mac/"+name)
        info.create_system=3
        info.external_attr=(0o100755 if name.endswith(".command") else 0o100644)<<16
        archive.writestr(info,source.read_bytes(),compress_type=ZIP_DEFLATED)
