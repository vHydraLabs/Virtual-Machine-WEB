import {notice} from "./locale.mjs";
import {profiles,diskSizes} from "./profiles.mjs";
const GiB=1024**3;
export function mountFile(fs,path,size,read,write) {
  fs.writeFile(path,new Uint8Array(0));
  const node=fs.lookupPath(path).node;
  // QEMU probes the capacity with both fstat and lseek(SEEK_END).
  const base=node.node_ops;
  node.node_ops={...base,getattr(n){return {...base.getattr(n),size,blocks:Math.ceil(size/512)};}};
  node.usedBytes=size;
  node.stream_ops={...node.stream_ops,
    read(_stream,buffer,offset,length,position) {
      const n=Math.max(0,Math.min(length,size-position));
      if (n) read(buffer.subarray(offset,offset+n),position);
      return n;
    },
    write(_stream,buffer,offset,length,position) {
      if (!write || position<0 || position+length>size) throw new fs.ErrnoError(29);
      write(buffer.subarray(offset,offset+length),position);return length;
    }
  };
}
export function attachIso(fs,file,readAhead=false) {
  const reader=new FileReaderSync();
  const block=256*1024;
  let start=-1, bytes=new Uint8Array(0);
  mountFile(fs,"/cd.iso",file.size,(out,at)=>{
    if(!readAhead || out.length>=block) {
      out.set(new Uint8Array(reader.readAsArrayBuffer(file.slice(at,at+out.length))));
      return;
    }
    if(at<start || at+out.length>start+bytes.length) {
      start=Math.floor(at/block)*block;
      bytes=new Uint8Array(reader.readAsArrayBuffer(file.slice(start,Math.max(start+block,at+out.length))));
    }
    out.set(bytes.subarray(at-start,at-start+out.length));
  });
}
const scope=new URL("./",self.location.href).pathname;
const namespace="hydra-"+Array.from(new TextEncoder().encode(scope),b=>b.toString(16).padStart(2,"0")).join("");
const magic=0x48594431;
const directory=async()=> (await navigator.storage.getDirectory()).getDirectoryHandle(namespace,{create:true});
const withDisk=(profile,fn)=>navigator.locks.request(namespace+"/"+profile,fn);
const busy=()=>notice("This disk is in use. Shut down its VM first.","Este disco está en uso. Apagá primero su VM.");
function metadata(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(bytes.length<8 || view.getUint32(0)!==magic || !diskSizes.includes(view.getUint32(4)))
    throw notice("Unrecognized virtual disk header.","Cabecera de disco desconocida.");
  const length=bytes[8]||0;
  return {gib:view.getUint32(4),name:new TextDecoder().decode(bytes.subarray(9,9+length))};
}
export async function openDisk(profile,gib,allowCreate) {
  return withDisk(profile,()=>openFile(profile,gib,allowCreate));
}
async function openFile(profile,gib,allowCreate) {
  const dir=await directory();
  let file;
  try {file=await dir.getFileHandle(profile+".disk",{create:allowCreate});}
  catch (error) {
    if (error.name==="NotFoundError") throw notice("Select an ISO to boot this system for the first time.","Elegí una ISO para el primer arranque de este sistema.");
    throw error;
  }
  const handle=await file.createSyncAccessHandle();
  try {
    const header=new Uint8Array(8), view=new DataView(header.buffer);
    if (handle.getSize()===0) {
      view.setUint32(0,magic);view.setUint32(4,gib);
      if(handle.write(header,{at:0})!==header.length) throw notice("Could not create the virtual disk.","No se pudo crear el disco.");
      handle.flush();
    } else {
      if(handle.read(header,{at:0})!==8 || view.getUint32(0)!==magic) throw notice("The local disk has an invalid format.","El disco local no tiene un formato válido.");
      gib=view.getUint32(4);
    }
    if (!diskSizes.includes(gib)) throw notice("Unknown disk capacity.","Capacidad de disco desconocida.");
    return {gib, handle, mount(fs) {
      mountFile(fs,"/disk.raw",gib*GiB,(out,pos)=>{
        // Some browsers require non-shared typed arrays in the OPFS API.
        const bytes=new Uint8Array(out.length);
        handle.read(bytes,{at:4096+pos});out.set(bytes);
      },(bytes,pos)=>{
        if(handle.write(new Uint8Array(bytes),{at:4096+pos})!==bytes.length) throw notice("There is no space left for the local disk.","No queda espacio para el disco local.");
      });
    }};
  } catch(error){handle.close();throw error;}
}

export async function listDisks() {
  const dir=await directory(), rows=[];
  for await(const [filename,file] of dir.entries()) {
    const id=filename.replace(/\.disk$/,"");
    if(filename!==id+".disk" || !Object.hasOwn(profiles,id) || id==="test" || file.kind!=="file") continue;
    await withDisk(id,async()=>{
      let locked=false,handle;
      try {
        handle=await file.createSyncAccessHandle();
        const header=new Uint8Array(264);handle.read(header,{at:0});
        rows.push({id,...metadata(header),bytes:handle.getSize(),busy:false});
      } catch(error) {
        locked=["NoModificationAllowedError","InvalidStateError"].includes(error.name);
        if(!locked && error.name!=="NotFoundError") throw error;
      } finally {handle?.close();}
      if(locked) {
        let info={name:"",gib:null,bytes:null};
        try {
          const snapshot=await file.getFile();
          info={...metadata(new Uint8Array(await snapshot.slice(0,264).arrayBuffer())),bytes:snapshot.size};
        } catch { /* An exclusive handle can prevent a concurrent snapshot. */ }
        rows.push({id,...info,busy:true});
      }
    });
  }
  return rows.sort((a,b)=>a.id.localeCompare(b.id));
}
export async function editDisk({id,action,name,gib,expected}) {
  if(!Object.hasOwn(profiles,id) || id==="test") throw Error("Unknown disk");
  return withDisk(id,async()=>{
    const dir=await directory(), file=await dir.getFileHandle(id+".disk");
    let handle;
    try {handle=await file.createSyncAccessHandle();}
    catch(error){if(["NoModificationAllowedError","InvalidStateError"].includes(error.name))throw busy();throw error;}
    try {
      const bytes=new Uint8Array(264);
      handle.read(bytes,{at:0});
      const old=metadata(bytes);
      if(!expected || old.gib!==expected.gib || old.name!==expected.name)
        throw notice("This disk changed. Reopen the disk list.","El disco cambió. Volvé a abrir la lista.");
      if(action==="rename") {
        if(typeof name!=="string" || !name.trim() || name.length>60) throw notice("Enter a name of 1–60 characters.","Ingresá un nombre de 1 a 60 caracteres.");
        const label=new TextEncoder().encode(name.trim()), entry=new Uint8Array(1+label.length);
        entry[0]=label.length;entry.set(label,1);
        if(handle.write(entry,{at:8})!==entry.length) throw Error("Disk label write failed");
      } else if(action==="grow") {
        if(!diskSizes.includes(gib) || gib<=old.gib) throw notice("Choose a larger capacity.","Elegí una capacidad mayor.");
        const capacity=new Uint8Array(4);new DataView(capacity.buffer).setUint32(0,gib);
        if(handle.write(capacity,{at:4})!==4) throw Error("Disk resize failed");
      } else if(action!=="delete") throw Error("Unknown disk operation");
      handle.flush();
    } finally {handle.close();}
    if(action==="delete") await dir.removeEntry(id+".disk");
  });
}
