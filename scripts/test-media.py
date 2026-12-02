"""Create an El Torito test CD with a VGA and disk write probe (CI only)."""
from pathlib import Path
import sys


def diagnostic_sector():
    # Write a known marker (our own boot sector) to sector 1 of the disposable IDE disk.
    # Draw a white stripe in VBE mode and animate one pixel every 10 ms of guest time.
    code = bytes.fromhex(
        "fa 31c0 8ed0 bc007c 8ec0 fb bb007c b80103 b90100 ba8000 cd13 "
        # Enter indexed VGA, fill VRAM with the BIOS green palette entry, then
        # wait for a keystroke before switching to the fast true-color path.
        "b81300 cd10 b800a0 8ec0 31ff b9007d b80202 fc f3ab 31c0 cd16 "
        # Program VGA directly as a Windows boot driver can: leave FFh in the
        # BIOS data area and draw a palette-mapped pixel in 640x480 planar VGA.
        "b81200 cd10 31c0 8ec0 26 c606 4904 ff "
        "bac803 b004 ee 42 30c0 ee b019 ee b03f ee "
        "b8040c 31db 31c9 31d2 cd10 31c0 cd16 "
        "b8024f bb1801 cd10 b800a0 8ec0 31ff b9ff3f b8ffff fc f3ab fb b80086 31c9 ba1027 cd15 26 fe06 8000 ebef"
    )
    return code.ljust(510, b"\0") + b"\x55\xaa"


if __name__ == "__main__":
    Path(sys.argv[1]).write_bytes(diagnostic_sector())
