import {notice} from "./locale.mjs";
// Raye's ISO9660 tree can place both boot files above byte 2^31.
// Keep extent arithmetic in JS Numbers and slice the File without copying the live filesystem.
const sector = 2048;
const decoder = new TextDecoder("ascii");

function record(bytes, offset) {
  const length = bytes[offset];
  if (length < 34 || offset + length > bytes.length || bytes[offset+32] > length-33)
    throw notice("The ISO9660 directory is incomplete.","Directorio ISO9660 incompleto.");
  const view = new DataView(bytes.buffer,bytes.byteOffset+offset,length);
  return {
    at: view.getUint32(2,true)*sector, size:view.getUint32(10,true), flags:bytes[offset+25],
    name:decoder.decode(bytes.subarray(offset+33,offset+33+bytes[offset+32])).replace(/;\d+$/,"").replace(/\.$/,"").toLowerCase()
  };
}
async function extent(file,entry) {
  if (entry.at+entry.size>file.size || entry.flags&128) throw notice("The Raye ISO is incomplete or uses an unsupported extent.","La ISO de Raye está incompleta o usa una extensión no compatible.");
  return file.slice(entry.at,entry.at+entry.size);
}
async function directory(file,entry) {
  if (!(entry.flags&2) || entry.size>4*1024*1024) throw notice("Invalid ISO9660 directory.","Directorio ISO9660 inválido.");
  const blob=await extent(file,entry);
  const bytes=new Uint8Array(await blob.arrayBuffer());
  const entries=new Map();
  for (let i=0;i<bytes.length;) {
    if (!bytes[i]) {i+=sector-i%sector; continue;}
    const child=record(bytes,i);
    entries.set(child.name,child); i+=bytes[i];
  }
  return entries;
}
export async function rayeBootFiles(file) {
  if (!file || file.size<17*sector) return null;
  for (let n=16;n<32;n++) {
    const bytes=new Uint8Array(await file.slice(n*sector,(n+1)*sector).arrayBuffer());
    if (bytes.length!==sector || decoder.decode(bytes.subarray(1,6))!=="CD001" || bytes[0]===255) return null;
    if (bytes[0]!==1) continue;
    if (!/^RAYE(?:[_ -]|$)/i.test(decoder.decode(bytes.subarray(40,72)).trim())) return null;
    const root=await directory(file,record(bytes,156));
    if (!root.has("casper")) throw notice("This Raye ISO has no /casper directory. Try the ISO boot menu (BIOS).","La ISO de Raye no contiene /casper. Podés probar el menú BIOS de la ISO.");
    const files=await directory(file,root.get("casper"));
    if (!files.has("vmlinuz") || !files.has("initrd")) throw notice("The Raye ISO is missing vmlinuz or initrd.","Faltan vmlinuz o initrd en la ISO de Raye.");
    const kernel=await extent(file,files.get("vmlinuz")), initrd=await extent(file,files.get("initrd"));
    const header=new Uint8Array(await kernel.slice(0,0x210).arrayBuffer());
    if (header[510]!==0x55 || header[511]!==0xaa || decoder.decode(header.subarray(514,518))!=="HdrS" || !initrd.size)
      throw notice("The Raye kernel or initrd is invalid. Check the integrity of the amd64 ISO.","El kernel o el initrd de Raye no es válido. Revisá la integridad de la ISO amd64.");
    return {kernel,initrd};
  }
  return null;
}
