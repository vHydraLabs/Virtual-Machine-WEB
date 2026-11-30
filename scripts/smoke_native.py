"""Exercise the packaged localhost entry point with a real native QEMU process."""
import json
import re
import sys
import tempfile
import threading
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile

with tempfile.TemporaryDirectory() as tmp:
    with ZipFile(sys.argv[1]) as archive:
        archive.extractall(tmp)
    app=Path(tmp)/"Hydra Labs Mac"
    sys.path.insert(0,str(app))
    import maquina
    maquina.vm=maquina.Machine(Path(tmp)/"disks")
    server=maquina.ThreadingHTTPServer(("127.0.0.1",0),maquina.Handler)
    thread=threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    base=f"http://127.0.0.1:{server.server_port}"
    token=re.search(r'name="session" content="([a-f0-9]+)"',urlopen(base).read().decode()).group(1)
    def api(path,payload=None):
        body=None if payload is None else json.dumps(payload).encode()
        req=Request(base+"/api/"+path,body,headers={"X-VM-Session":token,"Content-Type":"application/json","Origin":base})
        with urlopen(req,timeout=90) as r:return json.load(r)
    try:
        limits=api("state")["limits"]
        ram=min(8192,limits["ram"]-1024)
        assert ram>=4096
        for profile in ("win7","win11"):
            state=api("start",dict(profile=profile,cores=2,ram=ram,disk=64))
            assert state["running"] and state["config"]["ram"]==ram
            assert state["config"]["network"]=="nat"
            with maquina.vm.lock:
                buses=maquina.vm.qmp("query-pci")
                nics=[d for bus in buses for d in bus["devices"] if d["class_info"]["class"]==0x0200]
                backend=maquina.vm.qmp("human-monitor-command",{"command-line":"info usernet"})
            assert nics and ("VLAN" in backend.upper() or "NET" in backend.upper()), (nics,backend)
            if profile=="win11":
                with maquina.vm.lock:
                    tpms=maquina.vm.qmp("query-tpm")
                assert any(t["model"]=="tpm-tis" for t in tpms),tpms
            print(f"{profile}: native QEMU reports {ram} MiB, accelerator {state['acceleration']}",flush=True)
            assert not api("power",{"force":True})["running"]
        api("start",dict(profile="win7",cores=1,ram=512,disk=64,network="off",target=120))
        with maquina.vm.lock:
            buses=maquina.vm.qmp("query-pci")
        assert not any(d["class_info"]["class"]==0x0200 for bus in buses for d in bus["devices"])
        api("power",{"force":True})
    finally:
        server.shutdown();server.server_close()
        maquina.vm.stop();maquina.vm.temp.cleanup()
