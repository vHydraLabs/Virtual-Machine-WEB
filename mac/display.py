"""Stream incremental updates from QEMU's private RFB connection."""
import select
import struct
import zlib

RECT = struct.Struct(">HHHHI")
VNC_RECT = struct.Struct(">HHHHi")


def read_exact(reader, size):
    data = reader.read(size)
    if len(data) == size:
        return data
    parts = [data]
    remaining = size - len(data)
    while remaining:
        part = reader.read(remaining)
        if not part:
            raise EOFError("QEMU cerró la pantalla.")
        parts.append(part)
        remaining -= len(part)
    return b"".join(parts)


class Display:
    def __init__(self, sock):
        self.sock = sock
        self.reader = sock.makefile("rb", buffering=0)
        self.compressor = zlib.compressobj(1, wbits=31)

    def close(self):
        self.reader.close()
        self.sock.close()

    def connect(self):
        def read(n):
            return read_exact(self.reader, n)
        if read(12) != b"RFB 003.008\n":
            raise ValueError("Versión de pantalla incompatible.")
        self.sock.sendall(b"RFB 003.008\n")
        if 1 not in read(read(1)[0]):
            raise ValueError("La pantalla privada rechazó la conexión.")
        self.sock.sendall(b"\x01")
        if read(4) != bytes(4):
            raise ValueError("QEMU rechazó la pantalla.")
        self.sock.sendall(b"\x01")
        self.width, self.height, name_length = struct.unpack(">HH16xI", read(24))
        read(name_length)
        # Little-endian 32-bit RGB, with RGB in the browser's byte order.
        self.sock.sendall(struct.pack(">B3xBBBBHHHBBB3x", 0, 32, 24, 0, 1, 255, 255, 255, 0, 8, 16))
        self.sock.sendall(struct.pack(">BBHii", 2, 0, 2, 0, -223))

    def stream(self, output):
        def write(data):
            output.write(self.compressor.compress(data) + self.compressor.flush(zlib.Z_SYNC_FLUSH))
        write(RECT.pack(0, 0, self.width, self.height, 0))
        incremental = False
        while True:
            self.sock.sendall(struct.pack(">BBHHHH", 3, incremental, 0, 0, self.width, self.height))
            incremental = True
            while True:
                # Heartbeat also detects a tab closing on an idle desktop.
                if not select.select([self.sock], [], [], 1)[0]:
                    write(bytes(RECT.size))
                    continue
                kind = read_exact(self.reader, 1)[0]
                if kind == 0:
                    break
                if kind == 2:  # bell
                    continue
                if kind == 3:  # clipboard, ignored by this console
                    size, = struct.unpack(">3xI", read_exact(self.reader, 7))
                    read_exact(self.reader, size)
                    continue
                raise ValueError("Mensaje RFB desconocido.")
            count, = struct.unpack(">xH", read_exact(self.reader, 3))
            for _ in range(count):
                x, y, w, h, encoding = VNC_RECT.unpack(read_exact(self.reader, VNC_RECT.size))
                if encoding == -223:
                    self.width, self.height = w, h
                    write(RECT.pack(0, 0, w, h, 0))
                    incremental = False
                elif encoding == 0:
                    size = w * h * 4
                    write(RECT.pack(x, y, w, h, size) + read_exact(self.reader, size))
                else:
                    raise ValueError("Codificación RFB desconocida.")
