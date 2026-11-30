"""Manage local sparse raw disks. Display names never become filesystem paths."""
import os
from pathlib import Path
import tempfile

GIB = 1024 ** 3


def disk_info(directory, profile, active):
    image = directory / (profile + ".img")
    label = directory / (profile + ".label")
    stat = image.stat()
    return dict(id=profile, name=label.read_text() if label.is_file() else "",
                gib=stat.st_size // GIB, bytes=stat.st_blocks * 512, busy=active)


def list_disks(vm, profiles):
    return [disk_info(vm.directory, p, vm.running() and vm.profile == p)
            for p in sorted(profiles) if (vm.directory / (p + ".img")).is_file()]


def edit_disk(vm, profiles, request):
    profile = request.get("id")
    if profile not in profiles:
        raise ValueError("Unknown disk.")
    if vm.running() and vm.profile == profile:
        raise ValueError("Shut down the VM before editing this disk.")
    info = disk_info(vm.directory, profile, False)
    if request.get("expected") != {"gib": info["gib"], "name": info["name"]}:
        raise ValueError("The disk changed. Reopen the disk list.")
    action = request.get("action")
    label = vm.directory / (profile + ".label")
    image = vm.directory / (profile + ".img")
    if action == "rename":
        name = request.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
            raise ValueError("Enter a name of 1–60 characters.")
        with tempfile.NamedTemporaryFile(mode="w", dir=vm.directory, delete=False) as f:
            temp = Path(f.name)
            try:
                f.write(name.strip())
                f.flush()
                os.replace(temp, label)
            finally:
                temp.unlink(missing_ok=True)
    elif action == "grow":
        gib = request.get("gib")
        if type(gib) is not int or not info["gib"] < gib <= 128:
            raise ValueError("Choose a larger capacity up to 128 GiB.")
        with image.open("r+b") as f:
            f.truncate(gib * GIB)
    elif action == "delete":
        image.unlink()
        label.unlink(missing_ok=True)
    else:
        raise ValueError("Unknown disk operation.")
