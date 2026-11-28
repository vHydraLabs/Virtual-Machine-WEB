"""Build our freely redistributable BIOS keyboard smoke-test floppy."""
from pathlib import Path
code=bytearray.fromhex('fa31c08ed88ec08ed0bc007cfbb80300cd10be0000')
loop=len(code)
code.extend(bytes.fromhex('ac84c07400e6e9b40ebb0700cd10eb00'))
wait=len(code)
code[loop+4]=wait-loop-5
code[wait-1]=(loop-wait)&255
code.extend(bytes.fromhex('31c0cd16e6e9b40ebb0700cd10ebf1'))
code[-1]=(wait-len(code))&255
code[19:21]=(0x7c00+len(code)).to_bytes(2,'little')
code.extend(b'HYDRA BOOT OK\r\n\r\nQEMU x86 - BIOS\r\nTu PC virtual esta encendida. Escribi para probar el teclado.\r\n\0')
assert len(code)<510
Path(__file__).resolve().parents[1].joinpath('public/rom/probe.bin').write_bytes(code.ljust(510,b'\0')+b'\x55\xaa')
