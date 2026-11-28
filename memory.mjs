import {notice} from "./locale.mjs";
export const minRam=128, maxRam=2047;
export function guestRam(value, fallback) {
  const ram=value==null ? fallback : value;
  if (!Number.isInteger(ram) || ram<minRam || ram>maxRam)
    throw notice(`Enter ${minRam}–${maxRam} MiB of RAM, or leave the field empty for Auto.`,"Escribí entre "+minRam+" y "+maxRam+" MiB de RAM, o dejá el campo vacío para usar Auto.");
  return ram;
}

// This pinned wasm32 module imports a fixed-size shared heap (2300 MiB).
// Widen only env.memory's declared maximum when the requested guest needs it.
// The upstream digest is verified before this function runs. The heap never grows
// while QEMU is running, so its pthreads and generated TCG modules share stable views.
export function engineMemory(binary,ram) {
  const baseline=2300;
  const heapMiB=Math.max(baseline,ram+640);
  if (heapMiB>baseline) {
    const original=baseline*16, pages=heapMiB*16;
    const leb3=n=>[(n&127)|128,((n>>7)&127)|128,n>>14];
    const signature=[3,101,110,118,6,109,101,109,111,114,121,2,3,...leb3(original),...leb3(original)];
    let position=8,found=false;
    while(position<binary.length) {
      const id=binary[position++]; let size=0,shift=0,byte;
      do {byte=binary[position++];size+=(byte&127)*2**shift;shift+=7;} while (byte&128);
      const end=position+size;
      if (id===2) {
        for(let i=position;i<=end-signature.length;i++) {
          if(binary[i]===signature[0] && signature.every((v,j)=>binary[i+j]===v)) {
            binary.set(leb3(pages),i+signature.length-3);found=true;break;
          }
        }
        break;
      }
      position=end;
    }
    if(!found) throw notice("This engine build cannot reserve the requested memory.","Esta versión del motor no admite ampliar la memoria solicitada.");
  }
  try {return new WebAssembly.Memory({initial:heapMiB*16,maximum:heapMiB*16,shared:true});}
  catch {throw notice(`The browser could not reserve memory for ${ram} MiB of RAM. Try a smaller value.`,"El navegador no pudo reservar memoria para "+ram+" MiB de RAM. Probá un valor menor.");}
}
export function ramArgs(ram) {
  const args=["-m",String(ram)];
  if (ram>1792) {
    // Keep each host allocation below the wasm32 allocator's single-block limit.
    const first=Math.ceil(ram/2);
    for(const [i,size] of [first,ram-first].entries())
      args.push("-object","memory-backend-ram,id=ram"+i+",size="+size+"M","-numa","node,nodeid="+i+",memdev=ram"+i);
  }
  return args;
}
