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
        disk=next(row for row in api("disks") if row["id"]=="win7")
        assert disk["busy"]
        change=dict(id="win7",expected=dict(gib=disk["gib"],name=disk["name"]))
        from urllib.error import HTTPError
        try:api("disks",dict(change,action="delete"))
        except HTTPError as error:assert error.code==400
        else:raise AssertionError("Deleted a mounted disk")
        api("power",{"force":True})
        assert any(d["name"]=="Seven" for d in api("disks",dict(change,action="rename",name="Seven")))
        change["expected"]["name"]="Seven"
        resized=api("disks",dict(change,action="grow",gib=65))
        assert next(d for d in resized if d["id"]=="win7")["gib"]==65
        change["expected"]["gib"]=65
        assert not any(d["id"]=="win7" for d in api("disks",dict(change,action="delete")))
        print("Verified list, rename, grow, delete and mounted-disk protection.",flush=True)
    finally:
        server.shutdown();server.server_close()
        maquina.vm.stop();maquina.vm.temp.cleanup()
