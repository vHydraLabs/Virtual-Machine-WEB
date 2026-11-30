"""Read the visible linear framebuffer of QEMU's standard PCI VGA adapter."""
import ctypes
import ctypes.util
import os
import select
import sys
import struct
import time
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from display import RECT

SCANOUT = 65535
BAND = struct.Struct(">HH")
try:
    library = "damage.dylib" if sys.platform == "darwin" else "damage.so"
    damage = ctypes.CDLL(str(Path(__file__).parent / "native" / library))
    native_damage = damage.pack_damage_tiles
    damage.damage_capacity.argtypes = [ctypes.c_int] * 3
    damage.damage_capacity.restype = ctypes.c_size_t
    native_damage.argtypes = [ctypes.c_void_p] * 3 + [ctypes.c_int] * 5
    native_damage.restype = ctypes.c_size_t
except (OSError, AttributeError):
    native_damage = None
try:
    lz4_name = ctypes.util.find_library("lz4")
    fast_compress = ctypes.CDLL(lz4_name).LZ4_compress_fast if lz4_name else None
    if fast_compress:
        fast_compress.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int]
        fast_compress.restype = ctypes.c_int
except (OSError, AttributeError):
    fast_compress = None

memcmp = ctypes.CDLL(None).memcmp
memcmp.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t]
memcmp.restype = ctypes.c_int


class Frame:
    def __init__(self):
        self.users = 0
        self.pixels = bytearray()
        self.address = 0
        self.geometry = None

    def prepare(self, mode):
        if len(self.pixels) != mode[1]:
            self.pixels = bytearray(mode[1])
            self.address = ctypes.addressof(ctypes.c_ubyte.from_buffer(self.pixels))
        self.geometry = mode[2:]


class Scanout:
    def __init__(self, directory):
        self.path = Path(directory) / "scanout.fifo"
        os.mkfifo(self.path, 0o600)
        self.fd = os.open(self.path, os.O_RDWR | os.O_NONBLOCK)
        self.reader = ThreadPoolExecutor(max_workers=1)
        self.registers = bytearray(20)
        self.regions = None
        self.next_pci_check = 0
        self.next_mode_check = 0
        self.cached_mode = None
        self.condition = threading.Condition()
        self.subscribers = 0
        self.capture_thread = None
        self.latest = None
        self.closed = False

    def close(self):
        with self.condition:
            self.closed = True
            self.condition.notify_all()
        self.reader.shutdown(wait=True)
        os.close(self.fd)
        self.path.unlink(missing_ok=True)

    def _receive(self, buffer):
        view = memoryview(buffer)
        while view:
            try:
                count = os.readv(self.fd, [view])
            except BlockingIOError:
                if not select.select([self.fd], [], [], 2)[0]:
                    raise TimeoutError("QEMU no entregó la imagen.")
                continue
            if not count:
                raise EOFError("Se cerró la salida de video.")
            view = view[count:]
        return buffer

    def _read(self, vm, address, buffer):
        transfer = self.reader.submit(self._receive, buffer)
        vm.qmp("pmemsave", {"val": address, "size": len(buffer), "filename": str(self.path)})
        return transfer.result()

    def mode(self, vm):
        now = time.monotonic()
        if now >= self.next_mode_check:
            self.cached_mode = self._read_mode(vm)
            self.next_mode_check = now + 0.05
        return self.cached_mode

    def _read_mode(self, vm):
        if time.monotonic() >= self.next_pci_check:
            self.regions = None
            for bus in vm.qmp("query-pci"):
                for dev in bus["devices"]:
                    if (dev["id"]["vendor"], dev["id"]["device"]) == (0x1234, 0x1111):
                        bars = {r["bar"]: r for r in dev["regions"] if r["address"] > 0}
                        if 0 in bars and 2 in bars:
                            self.regions = bars[0], bars[2]
            self.next_pci_check = time.monotonic() + 0.5
        if not self.regions:
            return None
        video, control = self.regions
        # Bochs DISPI registers, two bytes each. Addresses never come from HTTP.
        address = control["address"] + 0x500
        regs = vm.video_registers(address) or self._read(vm, address, self.registers)
        ident, width, height, depth, flags, _, pitch, _, x, y = struct.unpack("<10H", regs)
        if ident not in range(0xb0c0, 0xb0c6) or not flags & 1 or depth not in (16, 24, 32):
            return None
        if not (0 < width <= pitch <= 16384 and 0 < height <= 8192 and x + width <= pitch):
            return None
        bpp = (depth + 7) // 8
        stride = pitch * bpp
        start = ((y * stride + x * bpp) // 4) * 4
        size = (height - 1) * stride + width * bpp
        if start + size > video["size"] or size > 32 * 1024**2:
            return None
        return video["address"] + start, size, width, height, stride, depth

    def _capture(self, vm):
        # Frames pinned by a subscriber stay immutable until its next delta is sent.
        # A slow socket can skip frames without blocking the VM or another viewer.
        slots = []
        idle = 0
        frame_time = 1 / vm.config.get("target", 60)
        deadline = time.monotonic()
        try:
            while True:
                with self.condition:
                    if self.closed or not self.subscribers:
                        return
                    previous = self.latest
                    frame = next((slot for slot in slots if slot is not previous and not slot.users), None)
                    if frame is None:
                        frame = Frame()
                        slots.append(frame)
                with vm.lock:
                    if self.closed or not vm.running() or vm.scanout is not self:
                        return
                    mode = self.mode(vm)
                    if not mode:
                        return
                    frame.prepare(mode)
                    self._read(vm, mode[0], frame.pixels)
                if previous is None or frame.geometry != previous.geometry or frame.pixels != previous.pixels:
                    with self.condition:
                        self.latest = frame
                        self.condition.notify_all()
                    idle = 0
                else:
                    idle += 1
                interval = 1 / 20 if idle >= 20 else frame_time / 4 if idle == 1 else frame_time
                deadline += interval
                now = time.monotonic()
                if now - deadline > frame_time:
                    deadline = now
                with self.condition:
                    self.condition.wait_for(lambda: self.closed or not self.subscribers,
                                            timeout=max(0, deadline - now))
        except (OSError, EOFError, ValueError):
            pass
        finally:
            with self.condition:
                self.latest = None
                self.capture_thread = None
                self.condition.notify_all()

    def stream(self, vm, output, rectangles=False, finish_frame=None, lz4=False):
        previous = current = packed = compressed = None
        packed_address = compressed_address = 0
        with self.condition:
            if self.closed:
                return
            self.subscribers += 1
            if self.capture_thread is None:
                self.capture_thread = threading.Thread(target=self._capture, args=(vm,), daemon=True)
                self.capture_thread.start()
            producer = self.capture_thread
        try:
            while True:
                with self.condition:
                    self.condition.wait_for(lambda: self.closed or self.capture_thread is not producer or
                                            self.latest is not previous, timeout=1)
                    if self.closed or self.capture_thread is not producer:
                        return
                    current = self.latest
                    if current is previous:
                        current = None
                    if current is not None:
                        current.users += 1
                if current is None:
                    output.write(bytes(RECT.size))
                else:
                    w, h, stride, depth = current.geometry
                    first = previous is None or previous.geometry != current.geometry
                    if rectangles and native_damage is not None:
                        if first:
                            packed = bytearray(damage.damage_capacity(w, h, depth // 8))
                            packed_address = ctypes.addressof(ctypes.c_ubyte.from_buffer(packed))
                            if lz4:
                                compressed = bytearray(len(packed))
                                compressed_address = ctypes.addressof(ctypes.c_ubyte.from_buffer(compressed))
                        length = native_damage(current.address, current.address if first else previous.address,
                                               packed_address, w, h, stride, depth // 8, first)
                        encoded = 0
                        if lz4 and length >= 4096:
                            encoded = fast_compress(packed_address, compressed_address, length, length-4, 2)
                        if encoded:
                            output.write(RECT.pack(65533, depth, w, h, encoded + 4) + struct.pack(">I", length))
                            output.write(memoryview(compressed)[:encoded])
                        elif length:
                            output.write(RECT.pack(65534, depth, w, h, length))
                            output.write(memoryview(packed)[:length])
                    else:
                        self._write_bands(output, current, previous, first)
                if finish_frame:
                    finish_frame()
                if current is not None:
                    with self.condition:
                        if previous is not None:
                            previous.users -= 1
                        previous, current = current, None
        finally:
            with self.condition:
                if current is not None:
                    current.users -= 1
                if previous is not None:
                    previous.users -= 1
                self.subscribers -= 1
                self.condition.notify_all()

    @staticmethod
    def _write_bands(output, current, previous, first):
        w, h, stride, depth = current.geometry
        rows = w * (depth // 8)
        data = memoryview(current.pixels)
        spans = []
        start = None
        for row in range(0, h, 32):
            end = min(row + 32, h)
            count = min(len(data), end * stride) - row * stride
            changed = first or memcmp(current.address + row * stride, previous.address + row * stride, count)
            if changed and start is None:
                start = row
            if not changed and start is not None:
                spans.append((start, row))
                start = None
        if start is not None:
            spans.append((start, h))
        length = sum(BAND.size + (end - start) * rows for start, end in spans)
        output.write(RECT.pack(SCANOUT, depth, w, h, length))
        for start, end in spans:
            output.write(BAND.pack(start, end - start))
            if rows == stride:
                output.write(data[start * stride:end * stride])
            else:
                for row in range(start, end):
                    output.write(data[row * stride:row * stride + rows])
