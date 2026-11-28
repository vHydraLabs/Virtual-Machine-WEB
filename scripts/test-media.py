"""Create an El Torito test CD with a VGA and disk write probe (CI only)."""
from pathlib import Path
import sys


def diagnostic_sector():
    # Write a known marker (our own boot sector) to sector 1 of the disposable IDE disk.
    # Then request a banked VBE mode and draw a white stripe in VGA memory.
    code = bytes.fromhex(
        "fa 31c0 8ed0 bc007c 8ec0 fb bb007c b80103 b90100 ba8000 cd13 "
        "b8024f bb1801 cd10 b800a0 8ec0 31ff b9ff3f b8ffff fc f3ab fb f4 ebfd"
    )
    return code.ljust(510, b"\0") + b"\x55\xaa"


if __name__ == "__main__":
    Path(sys.argv[1]).write_bytes(diagnostic_sector())
