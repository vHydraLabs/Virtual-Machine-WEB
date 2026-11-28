"""Secure Boot-capable firmware and persistent software TPM for x64 Windows."""
import os
from pathlib import Path
import shutil
import subprocess
import time


def start_windows_platform(directory, temporary):
    binary = shutil.which("qemu-system-x86_64")
    swtpm = shutil.which("swtpm")
    if not swtpm:
        raise ValueError("Windows 11 needs a software TPM. Run brew install swtpm.")
    folders = [Path(binary).resolve().parent.parent / "share/qemu"] if binary else []
    folders += [Path("/opt/homebrew/share/qemu"), Path("/usr/local/share/qemu"), Path("/usr/share/OVMF")]
    pairs = [("edk2-x86_64-secure-code.fd", name) for name in ("edk2-i386-secure-vars.fd","edk2-i386-vars.fd")]
    pairs += [("OVMF_CODE_4M.secboot.fd", "OVMF_VARS_4M.ms.fd")]
    for folder in folders:
        for code, template in pairs:
            if (folder/code).is_file() and (folder/template).is_file(): break
        else: continue
        break
    else:
        raise ValueError("The QEMU installation is missing x86_64 Secure Boot-capable EDK2 firmware.")
    state = directory / "win11-platform"
    state.mkdir(mode=0o700, exist_ok=True)
    nvram = state / "vars.fd"
    if not nvram.exists():
        staging=state / "vars.tmp"
        shutil.copyfile(folder/template, staging)
        os.replace(staging,nvram)
    sock=Path(temporary) / "tpm.sock"
    sock.unlink(missing_ok=True)
    proc=subprocess.Popen([swtpm,"socket","--tpm2","--tpmstate","dir="+str(state),
                           "--ctrl","type=unixio,path="+str(sock),"--terminate"],stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            if sock.exists() and proc.poll() is None: break
            if proc.poll() is not None: raise ValueError("The software TPM exited before startup.")
            time.sleep(.05)
        else: raise ValueError("The software TPM did not start.")
        opt=lambda path:str(path).replace(",",",,")
        return proc, ["-drive","if=pflash,format=raw,unit=0,readonly=on,file="+opt(folder/code),
                      "-drive","if=pflash,format=raw,unit=1,file="+opt(nvram),
                      "-chardev","socket,id=tpm,path="+opt(sock),"-tpmdev","emulator,id=tpm0,chardev=tpm",
                      "-device","tpm-tis,tpmdev=tpm0"]
    except BaseException:
        if proc.poll() is None:proc.terminate()
        proc.wait()
        raise
