import {notice} from "./locale.mjs";
import {diskSizes} from "./profiles.mjs";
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
export function attachIso(fs,file) {
  const reader=new FileReaderSync();
  mountFile(fs,"/cd.iso",file.size,(out,at)=>{
    out.set(new Uint8Array(reader.readAsArrayBuffer(file.slice(at,at+out.length))));
  });
}
export async function openDisk(profile,gib,allowCreate) {
  const root=await navigator.storage.getDirectory();
  const scope=new URL("./",self.location.href).pathname;
  const namespace=Array.from(new TextEncoder().encode(scope),b=>b.toString(16).padStart(2,"0")).join("");
  const dir=await root.getDirectoryHandle("hydra-"+namespace,{create:true});
  let file;
  try {file=await dir.getFileHandle(profile+".disk",{create:allowCreate});}
  catch (error) {
    if (error.name==="NotFoundError") throw notice("Select an ISO to boot this system for the first time.","Elegí una ISO para el primer arranque de este sistema.");
    throw error;
  }
  const handle=await file.createSyncAccessHandle();
  try {
    const header=new Uint8Array(8), magic=0x48594431, view=new DataView(header.buffer);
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
