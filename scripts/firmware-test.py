"""Build our freely redistributable BIOS keyboard smoke-test floppy."""
from pathlib import Path
code=bytearray.fromhex('fa31c08ed88ec08ed0bc007cfbb80300cd10be0000')
loop=len(code)
code.extend(bytes.fromhex('ac84c07400e6e9b40ebb0700cd10eb00'))
wait=len(code)
code[loop+4]=wait-loop-5
code[wait-1]=(loop-wait)&255
# A typed V switches to BIOS mode 12h and paints a white pixel.
code.extend(bytes.fromhex('31c0cd16e6e93c767407b40ebb0700cd10eb00'))
code[-1]=(wait-len(code))&255
code[wait+9]=8
code.extend(bytes.fromhex('b81200cd10b80f0c31db31c931d2cd10fbf4ebfc'))
code[19:21]=(0x7c00+len(code)).to_bytes(2,'little')
code.extend(b'HYDRA BOOT OK\r\n\r\nQEMU x86 - BIOS\r\nYour virtual PC is running. Type to test the keyboard. Press v for VGA graphics.\r\n\0')
assert len(code)<510
Path(__file__).resolve().parents[1].joinpath('rom/probe.bin').write_bytes(code.ljust(510,b'\0')+b'\x55\xaa')
