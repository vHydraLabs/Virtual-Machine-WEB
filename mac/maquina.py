import array
import base64
import signal
import fcntl
from disks import list_disks, edit_disk
from firmware import start_windows_platform
import ctypes
import json
import os
import platform
import secrets
import socket
import shutil
import subprocess
import sys
import tempfile
import struct
import threading
import zlib
import webbrowser
from contextlib import closing
from functools import lru_cache
from display import Display
from scanout import Scanout, fast_compress, native_damage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("HYDRA_DISKS", Path.home() / "Library/Application Support/Hydra Labs/Virtual Machine"))
SERVER_MODE = False
ISO_LIBRARY = Path(os.environ.get("HYDRA_ISOS", ROOT / "isos")) if SERVER_MODE or platform.system() != "Darwin" else None
UTM = Path("/Applications/UTM.app/Contents")
PROFILES = {"windows-xp", "windows", "win7", "win8", "win10", "win11", "linux"}
TOKEN = secrets.token_hex(32)
PAGES = {"/disk-panel.mjs":"disk-panel.mjs","/display-controls.mjs":"display-controls.mjs","/": "index.html", "/app.js": "app.js", "/gpu.js": "gpu.js", "/video-codec.js": "video-codec.js", "/video-worker.js": "video-worker.js", "/style.css": "style.css", "/locale.mjs":"locale.mjs"}


def iso_library():
    if ISO_LIBRARY is None or not ISO_LIBRARY.is_dir():
        return {}
    return {p.name: p for p in sorted(ISO_LIBRARY.iterdir())
            if p.suffix.lower() == ".iso" and not p.is_symlink() and p.is_file()}


class FrameGzip:
    def __init__(self, output):
        self.output = output
        self.codec = zlib.compressobj(1, wbits=31)
        self.pending = False

    def write(self, data):
        self.pending = True
        block = self.codec.compress(data)
        if block:
            self.output.write(block)

    def finish_frame(self):
        if self.pending:
            self.output.write(self.codec.flush(zlib.Z_SYNC_FLUSH))
            self.pending = False


def accepts_gzip(header):
    for encoding in header.lower().split(","):
        name, *parameters = encoding.strip().split(";")
        if name.strip() == "gzip":
            for item in parameters:
                key, _, value = item.strip().partition("=")
                if key == "q":
                    try:
                        return float(value) > 0
                    except ValueError:
                        return False
            return True
    return False


def limits():
    try:
        physical = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
        if physical <= 0: raise ValueError("unknown physical memory")
    except (OSError, ValueError):
        physical = int(subprocess.check_output(["/usr/sbin/sysctl","-n","hw.memsize"],text=True))
    return {"cores": os.cpu_count() or 1, "ram": physical // 1024**2}


@lru_cache(maxsize=1)
def engine():
    binary = shutil.which("qemu-system-x86_64")
    if not binary:
        binary = next((p for p in ("/usr/local/bin/qemu-system-x86_64", "/opt/homebrew/bin/qemu-system-x86_64") if os.access(p, os.X_OK)), None)
    env = os.environ.copy()
    library = UTM / "Frameworks/qemu-x86_64-softmmu.framework/qemu-x86_64-softmmu"
    candidates = []
    if binary:
        candidates.append(([binary], env))
    if library.is_file():
        firmware = ["-L", str(UTM / "Resources/qemu")]
        host = ROOT / "native/utm-qemu"
        if os.access(host, os.X_OK):
            candidates.append(([str(host), *firmware], env))
        launcher = UTM / "XPCServices/QEMUHelper.xpc/Contents/MacOS/QEMULauncher.app/Contents/MacOS/QEMULauncher"
        if launcher.is_file():
            candidates.append(([str(launcher), str(library), *firmware], env))
        candidates.append(([sys.executable, str(Path(__file__).resolve()), "--utm-engine", *firmware],
                           dict(env, DYLD_FRAMEWORK_PATH=str(UTM / "Frameworks"))))
    hardware = {"Darwin": "hvf", "Linux": "kvm"}.get(platform.system())
    modes = []
    if hardware and platform.machine().lower() in {"x86_64", "amd64"}:
        modes.append((hardware, "host"))
    modes.append(("tcg,thread=multi", "max"))
    # Validate the actual engine and CPU before opening a user disk.
    for accel, cpu in modes:
        for base, environment in candidates:
            command = [*base, "-accel", accel, "-cpu", cpu]
            try:
                probe = subprocess.run(command + ["-machine", "pc", "-m", "128", "-S", "-nodefaults",
                    "-display", "none", "-qmp", "stdio"], env=environment, capture_output=True, text=True,
                    input='{"execute":"qmp_capabilities"}\n{"execute":"query-cpus-fast"}\n{"execute":"query-vnc","id":"vnc"}\n{"execute":"quit"}\n', timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                continue
            if probe.returncode == 0 and '"cpu-index"' in probe.stdout:
                replies = [json.loads(line) for line in probe.stdout.splitlines() if line.startswith("{")]
                vnc = any(reply.get("id") == "vnc" and "enabled" in reply.get("return", {}) for reply in replies)
                return command, environment, accel.split(",")[0], vnc
    raise ValueError("QEMU could not start. Install it with brew install qemu.")


def run_utm():
    lib = ctypes.CDLL(str(UTM / "Frameworks/qemu-x86_64-softmmu.framework/qemu-x86_64-softmmu"))
    args = [b"qemu-system-x86_64", *(os.fsencode(s) for s in sys.argv[2:])]
    array = (ctypes.c_char_p * (len(args) + 1))(*args, None)
    lib.qemu_init(len(args), array)
    lib.qemu_main_loop()
    lib.qemu_cleanup(0)


def register_args(fd):
    return ["-chardev", f"socket,id=vberegs,fd={fd}", "-qtest", "chardev:vberegs", "-qtest-log", os.devnull]


@lru_cache(maxsize=8)
def supports_register_channel(base):
    # QEMU builds can omit qtest. Probe before opening the persistent disk.
    client, peer = socket.socketpair()
    with client, peer:
        try:
            probe = subprocess.run([*base, "-machine", "pc", "-m", "128", "-S", "-nodefaults",
                "-display", "none", "-qmp", "stdio", *register_args(peer.fileno())],
                pass_fds=(peer.fileno(),), env=engine()[1], input=b'{"execute":"qmp_capabilities"}\n{"execute":"quit"}\n',
                capture_output=True, timeout=4)
            return probe.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            return False


class Machine:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.tpm = None
        self.process = None
        self.control = None
        self.replies = None
        self.register_socket = None
        self.acceleration = None
        self.incremental = False
        self.scanout = None
        self.medium = None
        self.profile = None
        self.last_profile_file = self.directory / ".last-profile"
        try:
            self.last_profile = self.last_profile_file.read_text().strip()
        except OSError:
            self.last_profile = None
        self.config = None
        self.temp = tempfile.TemporaryDirectory(prefix="hydra-vm-",dir="/tmp")
        self.screen = Path(self.temp.name) / "monitor.ppm"
        self.log = Path(self.temp.name) / "qemu.log"

    def running(self):
        return self.process is not None and self.process.poll() is None

    def qmp(self, name, arguments=None, fd=None):
        command = {"execute": name}
        if arguments:
            command["arguments"] = arguments
        message = (json.dumps(command) + "\n").encode()
        if fd is None:
            self.control.sendall(message)
        else:
            self.control.sendmsg([message], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", [fd]))])
        while line := self.replies.readline():
            reply = json.loads(line)
            if "error" in reply:
                raise ValueError(reply["error"]["desc"])
            if "return" in reply:
                return reply["return"]
        raise ValueError(self.log.read_text(errors="replace")[-600:] or "The virtual machine powered off.")

    def video_registers(self, address):
        if self.register_socket is None:
            return None
        try:
            # Only query the 20 bytes of the VGA register window discovered via PCI.
            self.register_socket.sendall(f"b64read {address:#x} 20\n".encode())
            reply = bytearray()
            while len(reply) < 64 and not reply.endswith(b"\n"):
                chunk = self.register_socket.recv(64 - len(reply))
                if not chunk:
                    break
                reply.extend(chunk)
            if reply.startswith(b"OK ") and reply.endswith(b"\n"):
                data = base64.b64decode(reply[3:-1], validate=True)
                if len(data) == 20:
                    return data
        except (OSError, ValueError):
            pass
        self.register_socket.close()
        self.register_socket = None
        return None

    def state(self):
        video = False
        if self.running() and self.scanout:
            try:
                video = self.scanout.mode(self) is not None
            except (OSError, ValueError, EOFError):
                pass
        disks = {p: (self.directory / (p + ".img")).stat().st_size // 1024**3
                 for p in PROFILES if (self.directory / (p + ".img")).is_file()}
        preferred = self.last_profile
        if preferred not in disks:
            preferred = next(iter(disks)) if len(disks) == 1 else None
        return {"running": self.running(), "video": video, "acceleration": self.acceleration,
                "incremental": self.incremental, "profile": self.profile, "config": self.config,
                "iso": self.medium.name if self.medium else None, "disks": disks, "preferredProfile": preferred}

    def start(self, cfg):
        if self.running():
            raise ValueError("A virtual machine is already running.")
        profile = cfg["profile"]
        if profile not in PROFILES:
            raise ValueError("Unknown system profile.")
        bounds = limits()
        for key, low, high in [("ram", 128, bounds["ram"]), ("cores", 1, bounds["cores"]), ("disk", 1, 128)]:
            if type(cfg.get(key)) is not int or not low <= cfg[key] <= high:
                raise ValueError("Value out of range for " + key)
        win11 = profile == "win11"
        network = cfg.get("network", "nat")
        adapter = cfg.get("adapter", "auto")
        target = cfg.get("target", 60)
        if network not in ("nat", "off") or adapter not in ("auto", "e1000", "rtl8139", "virtio-net-pci"):
            raise ValueError("Unknown Ethernet configuration.")
        if type(target) is not int or target not in (30, 60, 120):
            raise ValueError("Unknown display refresh target.")
        model = adapter if adapter != "auto" else ("e1000e" if win11 else "rtl8139" if profile == "windows-xp" else "e1000")
        nic = f"user,model={model}" if network == "nat" else "none"
        if win11 and (cfg["ram"]<4096 or cfg["cores"]<2 or cfg["disk"]<64):
            raise ValueError("Windows 11 needs at least 4096 MiB, 2 CPU cores and a 64 GiB disk.")
        disk = self.directory / (profile + ".img")
        if self.medium is None:
            if not disk.is_file():
                raise ValueError("No saved disk for this system. Select your installed system in Virtual disks, or choose an installation ISO.")
            with disk.open("rb") as image:
                first_sectors = image.read(1024)
            if not any(first_sectors) and disk.stat().st_blocks == 0:
                raise ValueError("This virtual disk has no stored data. Select your installed system in Virtual disks, or attach its installation ISO.")
            if profile not in {"linux", "win11"} and not any(first_sectors[:512]):
                raise ValueError("This Windows disk has an empty boot sector. Select the previously installed system in Virtual disks, or attach the Windows ISO for installation or repair.")
        base, env, self.acceleration, self.incremental = engine()
        cmd = list(base)
        raye = profile == "linux" and cfg.get("preset") == "raye"
        video = ["-vga", "std"]
        if raye:
            sizes = {"1280x800": (1280, 800), "1024x640": (1024, 640)}
            resolution = cfg.get("resolution", "1280x800")
            if not isinstance(resolution, str) or resolution not in sizes:
                raise ValueError("Unknown Raye resolution.")
            width, height = sizes[resolution]
            video = ["-device", f"VGA,edid=on,xres={width},yres={height},refresh_rate={target*1000}"]
        if not disk.exists():
            with disk.open("xb") as f:
                f.truncate(cfg["disk"] * 1024**3)
        cmd += ["-machine", "q35,smm=on" if win11 else "pc", "-smp", f"sockets=1,cores={cfg['cores']},threads=1",
                "-m", str(cfg["ram"]), "-nodefaults", *video, "-display", "none",
                "-nic", nic, "-usb", "-device", "usb-tablet", "-rtc", "base=localtime",
                "-drive", "file=" + str(disk).replace(",", ",,") + ",format=raw,if=ide,index=0",
                "-monitor", "none", "-serial", "none"]
        if win11:
            # Q35 exposes SATA ports as separate IDE buses, not legacy master/slave pairs.
            cmd[cmd.index("-drive")+1]="file="+str(disk).replace(",",",,")+",format=raw,if=none,id=osdisk"
            cmd += ["-device","ide-hd,drive=osdisk,bus=ide.0"]
        if self.incremental:
            cmd += ["-vnc", "none"]
        if self.medium:
            if win11:
                cmd += ["-drive","file="+str(self.medium).replace(",",",,")+",format=raw,if=none,media=cdrom,readonly=on,id=install",
                        "-device","ide-cd,drive=install,bus=ide.1"]
            else:
                cmd += ["-drive", "file=" + str(self.medium).replace(",", ",,") + ",format=raw,media=cdrom,readonly=on,if=ide,index=2"]
        cmd += ["-boot", "order=c,once=dc,menu=on" if self.medium else "order=c,menu=on"]
        self.profile = profile
        self.config = dict(cfg, network=network, adapter=adapter, target=target, disk=disk.stat().st_size // 1024**3)
        self.stop()
        self.control, child = socket.socketpair()
        reg_peer = None
        self.replies = self.control.makefile("rb")
        try:
            with child, self.log.open("w") as log:
                if win11:
                    self.tpm, platform_args = start_windows_platform(self.directory,self.temp.name)
                    cmd += platform_args
                cmd += ["-chardev", f"socket,id=control,fd={child.fileno()}", "-mon", "chardev=control,mode=control"]
                inherited = [child.fileno()]
                if supports_register_channel(tuple(base)):
                    self.register_socket, reg_peer = socket.socketpair()
                    self.register_socket.settimeout(1)
                    cmd.extend(register_args(reg_peer.fileno()))
                    inherited.append(reg_peer.fileno())
                try:
                    self.process = subprocess.Popen(cmd, pass_fds=inherited, stdin=subprocess.DEVNULL,
                                                    stdout=log, stderr=log, env=env)
                finally:
                    if reg_peer:
                        reg_peer.close()
            greeting = self.replies.readline()
            if not greeting or "QMP" not in json.loads(greeting):
                raise ValueError(self.log.read_text(errors="replace")[-600:] or "QEMU could not start.")
            self.qmp("qmp_capabilities")
            actual=self.qmp("query-memory-size-summary")["base-memory"] // 1024**2
            if actual != cfg["ram"]:
                raise ValueError(f"QEMU reported {actual} MiB instead of {cfg['ram']} MiB.")
            self.config["ram"]=actual
            try:
                self.scanout = Scanout(self.temp.name)
            except OSError:
                pass
        except Exception:
            self.stop()
            raise
        if self.last_profile != profile:
            staged = self.last_profile_file.with_suffix(".tmp")
            try:
                staged.write_text(profile)
                staged.replace(self.last_profile_file)
            except OSError as error:
                print(f"Could not remember the selected system: {error}", file=sys.stderr)
            self.last_profile = profile
        return self.state()

    def stop(self):
        with self.lock:
            self._stop()

    def _stop(self):
        if self.running():
            self.process.terminate()
            try:
                self.process.wait(timeout=4)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        if self.tpm:
            if self.tpm.poll() is None:
                self.tpm.terminate()
            try:self.tpm.wait(3)
            except subprocess.TimeoutExpired:self.tpm.kill();self.tpm.wait()
            self.tpm=None
        if self.scanout:
            self.scanout.close()
            self.scanout = None
        if self.register_socket:
            self.register_socket.close()
            self.register_socket = None
        if self.replies:
            self.replies.close()
            self.replies = None
        if self.control:
            self.control.close()
            self.control = None
        self.process = None

    def display(self):
        client, peer = socket.socketpair()
        try:
            with peer:
                self.qmp("getfd", {"fdname": "display"}, peer.fileno())
                self.qmp("add_client", {"protocol": "vnc", "fdname": "display"})
            return Display(client)
        except Exception:
            client.close()
            raise

    def frame(self):
        self.qmp("screendump", {"filename": str(self.screen)})
        with self.screen.open("rb") as f:
            if f.readline().strip() != b"P6":
                raise ValueError("Formato de pantalla desconocido.")
            width, height = map(int, f.readline().split())
            if f.readline().strip() != b"255":
                raise ValueError("Profundidad de color desconocida.")
            pixels = f.read()
        stride = width * 3
        rows = b"".join(b"\0" + pixels[i:i+stride] for i in range(0, len(pixels), stride))
        def chunk(tag, data):
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
        header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
        return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows, 1)) + chunk(b"IEND", b"")



class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        if self.connection.family in (socket.AF_INET, socket.AF_INET6):
            self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

    def log_message(self, *args):
        pass

    def send(self, status, data, mime):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(data)

    def dispatch(self, method):
        path = urlsplit(self.path).path
        local = f"127.0.0.1:{self.server.server_port}"
        if self.headers.get("Host") != local:
            raise PermissionError()
        if method=="POST" and self.headers.get("Origin") not in (None,"http://"+local):
            raise PermissionError()
        if method == "GET" and path in PAGES:
            asset = ROOT / PAGES[path]
            if not asset.exists() and path in {"/style.css","/locale.mjs","/display-controls.mjs","/disk-panel.mjs"}:
                asset = ROOT.parent / PAGES[path]
            data = asset.read_bytes()
            if path == "/":
                data = data.replace(b"__SESSION__", TOKEN.encode())
            self.send(200, data, {"/":"text/html; charset=utf-8", "/style.css":"text/css"}.get(path, "text/javascript"))
            return
        if self.headers.get("X-VM-Session") != TOKEN:
            raise PermissionError()
        if method == "GET" and path == "/api/video":
            with vm.lock:
                video = vm.scanout
                active = vm.running() and video and video.mode(vm)
            if not active:
                self.send(409, b"Video mode changed", "text/plain")
                return
            query = parse_qs(urlsplit(self.path).query)
            rectangles = query.get("rects") == ["1"]
            use_lz4 = bool(SERVER_MODE and rectangles and query.get("codec") == ["lz4"]
                           and fast_compress and native_damage)
            compress = SERVER_MODE and not use_lz4 and accepts_gzip(self.headers.get("Accept-Encoding", ""))
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Cache-Control", "no-store, no-transform")
            self.send_header("Vary", "Accept-Encoding")
            if compress:
                self.send_header("Content-Encoding", "gzip")
            self.end_headers()
            try:
                writer = FrameGzip(self.wfile) if compress else self.wfile
                video.stream(vm, writer, rectangles=rectangles, lz4=use_lz4,
                             finish_frame=writer.finish_frame if compress else None)
                if compress:
                    self.wfile.write(writer.codec.flush(zlib.Z_FINISH))
            except (EOFError, ValueError, OSError):
                pass
            return
        if method == "GET" and path == "/api/display":
            with vm.lock:
                if not vm.running():
                    self.send(409, b"Stopped", "text/plain")
                    return
                display = vm.display()
            with closing(display):
                display.connect()
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                try:
                    display.stream(self.wfile)
                except (EOFError, OSError, ValueError):
                    pass
            return
        with vm.lock:
            if method == "GET" and path == "/api/screen" and vm.running():
                self.send(200, vm.frame(), "image/png")
                return
            result = None
            if method == "GET" and path == "/api/state":
                result = {**vm.state(), "limits": limits(), "library": sorted(iso_library()) if ISO_LIBRARY is not None else None}
            elif method=="GET" and path=="/api/disks":
                result=list_disks(vm,PROFILES)
            elif method == "POST":
                size = int(self.headers.get("Content-Length", "0"))
                if size < 0 or size > 8192:
                    raise ValueError("Request too large.")
                cfg = json.loads(self.rfile.read(size) or b"{}")
                if path == "/api/start":
                    result = vm.start(cfg)
                elif path=="/api/disks":
                    edit_disk(vm,PROFILES,cfg)
                    result=list_disks(vm,PROFILES)
                elif path == "/api/iso" and not vm.running():
                    if cfg.get("clear"):
                        vm.medium = None
                    elif ISO_LIBRARY is not None:
                        name = cfg.get("name")
                        media = iso_library()
                        if not isinstance(name, str) or name not in media:
                            raise ValueError("Elegí una ISO de la biblioteca del servidor.")
                        vm.medium = media[name]
                    else:
                        choice = subprocess.run(["osascript", "-e", 'POSIX path of (choose file with prompt "Choose an installation ISO" of type {"iso"})'], capture_output=True, text=True)
                        if choice.returncode == 0:
                            vm.medium = Path(choice.stdout.strip())
                        elif "(-128)" not in choice.stderr:
                            raise ValueError("Could not open the file picker.")
                    result = vm.state()
                elif path == "/api/power" and vm.running():
                    if cfg.get("force") is True:
                        vm.stop()
                    else:
                        vm.qmp("system_powerdown")
                    result = vm.state()
                elif path == "/api/input" and vm.running():
                    events = cfg["events"]
                    if not isinstance(events, list) or not 1 <= len(events) <= 16 or any(e.get("type") not in {"key","btn","abs"} for e in events):
                        raise ValueError("Invalid input.")
                    vm.qmp("input-send-event", {"events": events})
                    result = {}
            if result is None:
                self.send(404, b"Unavailable", "text/plain")
            else:
                self.send(200, json.dumps(result).encode(), "application/json")

    def handle_method(self, method):
        try:
            self.dispatch(method)
        except PermissionError:
            self.send(403, b"Forbidden", "text/plain")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (ValueError, KeyError, TypeError, OSError, EOFError) as err:
            self.send(400, json.dumps({"error": str(err)}).encode(), "application/json")

    def do_GET(self):
        self.handle_method("GET")

    def do_POST(self):
        self.handle_method("POST")


if __name__ == "__main__":
    if "--utm-engine" in sys.argv:
        run_utm()
    else:
        DATA.mkdir(parents=True,exist_ok=True,mode=0o700)
        session_lock=(DATA/".session-lock").open("a")
        try:fcntl.flock(session_lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:sys.exit("Hydra Labs is already open on this Mac.")
        vm = Machine(DATA)
        try:
            server = ThreadingHTTPServer(("127.0.0.1", 8080 if SERVER_MODE else 0), Handler)
        except PermissionError:
            sys.exit("Could not open a localhost port. Run Start Hydra.command on your Mac.")
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"Virtual machine at {url}\nKeep this terminal open while using the VM.", flush=True)
        if SERVER_MODE:
            signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        else:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            vm.stop()
            server.server_close()
