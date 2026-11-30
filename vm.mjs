import {notice} from "./locale.mjs";
import startQemu from "./runtime/qemu.mjs";
import {Monitor} from "./monitor.mjs";
import {attachIso,openDisk} from "./storage.mjs";

import {rayeBootFiles} from "./iso-boot.mjs";
import {profiles,diskSizes} from "./profiles.mjs";
import {guestRam,engineMemory,ramArgs} from "./memory.mjs";
import {VgaDisplay} from "./vga.mjs";

const runtime=new URL("./runtime/",import.meta.url);
const upstream="https://raw.githubusercontent.com/ktock/qemu-wasm-demo-images/b7c549b5e6f4c376f76483a03e983214421434ad/alpine-x86_64/qemu-system-x86_64.wasm";
const post=(type,fields={})=>self.postMessage({type,...fields});
let moduleInstance,monitor,disk,active=false,stopping=false,frameInFlight=false,shown=false,diagnostic=false,probeReady=false;
let lastError="",bootTimer,probeText="";
const wait=ms=>new Promise(r=>setTimeout(r,ms));

function closeDisk() {
  if(!disk) return;
  const file=disk.handle;disk=null;
  try {file.flush();} finally {file.close();}
}
function finish(error) {
  if(stopping) return;
  stopping=true;active=false;clearTimeout(bootTimer);
  let message=error?.message;
  try{closeDisk();}catch(e){message=e.message;}
  post(message?"error":"off",{message,es:message===error?.message?error?.es:undefined});
}
async function getFile(url) {
  const r=await fetch(url);
  if(!r.ok) throw notice(`Could not load ${r.url} (HTTP ${r.status}).`,`No se pudo cargar ${r.url} (HTTP ${r.status}).`);
  return new Uint8Array(await r.arrayBuffer());
}
async function getEngine() {
  const path=new URL("qemu-system-x86_64.wasm",runtime);
  let binary;
  try {binary=await getFile(path);} catch {binary=await getFile(upstream);}
  if(binary.length!==40799480) throw notice("The emulator download is incomplete.","La descarga del motor está incompleta.");
  // Git's immutable blob ID also covers the object size and type.
  const prefix=new TextEncoder().encode("blob "+binary.length+"\0");
  const content=new Uint8Array(prefix.length+binary.length);content.set(prefix);content.set(binary,prefix.length);
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-1",content));
  if(Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("")!=="fef74e9681c75a5828c071c69069a1e82dc61dd5")
    throw notice("The downloaded emulator does not match the Hydra Labs release.","El motor descargado no coincide con la versión de Hydra Labs.");
  return binary;
}
let previousPixels, previousWords, liveWords, previousWidth, previousFormat, transferBuffer;
function publishChanges({width,height,rgb,format="rgb"}) {
  let first=0, end=rgb.length;
  if (previousWidth===width && previousFormat===format && previousPixels?.length===end) {
    // Scan four bytes at once on aligned framebuffers. The upload covers whole rows.
    if (previousWords && rgb.byteOffset%4===0) {
      if (!liveWords || liveWords.buffer!==rgb.buffer || liveWords.byteOffset!==rgb.byteOffset || liveWords.byteLength!==end)
        liveWords=new Uint32Array(rgb.buffer,rgb.byteOffset,end/4);
      let head=0,tail=liveWords.length;
      while(head<tail && liveWords[head]===previousWords[head]) head++;
      if(head===tail) return;
      while(tail>head && liveWords[tail-1]===previousWords[tail-1]) tail--;
      first=head*4; end=tail*4;
    } else {
      while(first<end && rgb[first]===previousPixels[first]) first++;
      if(first===end) return;
      while(end>first && rgb[end-1]===previousPixels[end-1]) end--;
    }
  } else {
    previousPixels=new Uint8Array(end);
    previousWords=end%4===0 ? new Uint32Array(previousPixels.buffer) : null;
    previousWidth=width; previousFormat=format;
  }
  const stride=width*(format==="bgrx"?4:3), top=Math.floor(first/stride), bottom=Math.ceil(end/stride);
  const strip=rgb.subarray(top*stride,bottom*stride);
  if (!transferBuffer || transferBuffer.byteLength<strip.length) transferBuffer=new ArrayBuffer(strip.length);
  const snapshot=new Uint8Array(transferBuffer,0,strip.length);
  snapshot.set(strip); previousPixels.set(snapshot,top*stride);
  frameInFlight=true;
  self.postMessage({type:"frame",width,height,format,top,rows:bottom-top,buffer:transferBuffer},[transferBuffer]);
  transferBuffer=null;
}
async function watchKernel() {
  let tail="", stage=0;
  while(active) {
    const chunk=await monitor.command("ringbuf-read",{device:"bootlog",size:65536},null);
    if(!active) return;
    if(chunk) post("bootLog",{chunk});
    tail+=chunk;
    const panic=/Kernel panic - not syncing: ([^\r\n]+)[\r\n]/.exec(tail);
    if(panic) {
      post("controlError",{message:"Linux kernel panic: "+panic[1],es:"Error crítico del kernel Linux: "+panic[1]});
      return;
    }
    if(stage===0 && tail.includes("Linux version ")) {stage=1;post("kernel",{stage:"linux"});}
    if(stage<2 && /Run \/init as init process|systemd\[1\]/.test(tail)) {stage=2;post("kernel",{stage:"userspace"});}
    tail=tail.slice(-256);
    await wait(stage<2 ? 1000 : 3000);
  }
}
let acknowledgeFrame;
async function capture(target) {
  const interval=1000/target;
  let deadline=performance.now();
  let nextHeartbeat=0;
  const display=new VgaDisplay(moduleInstance,monitor,target===120 ? interval : 200);
  let layout=null;
  while(active) {
    if(!shown) { await wait(200); deadline=performance.now(); continue; }
    if(frameInFlight) await new Promise(resolve=>{acknowledgeFrame=resolve;});
    if(!active) return;
    {
      const frame=await display.getFrame();
      if (!active) return;
      if(target===120 && frame && display.packed) {
        const {rgb,width,height,format}=frame;
        const regs=display.registerView?.byteOffset;
        if(!layout || layout.regs!==regs || (!regs && layout.offset!==rgb.byteOffset) || layout.width!==width || layout.height!==height || layout.format!==format) {
          const memory=layout ? undefined : rgb.buffer;
          layout={offset:rgb.byteOffset,width,height,format,regs,vram:display.vram,capacity:display.capacity};
          post("sharedDisplay",{...layout,memory});
        }
      } else {
        if(layout) {
          post("endSharedDisplay"); layout=null;
          previousPixels=previousWords=liveWords=null;
        }
        if(frame) publishChanges(frame);
      }
      if(performance.now()>=nextHeartbeat){
        nextHeartbeat=performance.now()+1000;
        post("displayStatus",{state:display.state});
      }
      if(diagnostic) {
        const fs=moduleInstance.FS;
        if(fs.analyzePath("/probe.log").exists) {
          const log=fs.readFile("/probe.log",{encoding:"utf8"});
          if(!probeReady && log.includes("HYDRA BOOT OK")){probeReady=true;post("booted");}
          if(probeReady && log!==probeText){probeText=log;post("probe",{tail:log.slice(-32)});}
        }
      }
    }
    // Capture work consumes the current frame budget. Skip expired deadlines.
    if(layout?.regs) {
      await wait(50); deadline=performance.now(); continue;
    }
    deadline+=interval;
    const now=performance.now();
    if(deadline<now) deadline=now;
    await wait(Math.max(0,deadline-now));
  }
}
function networkOptions(mode,adapter,endpoint,profile) {
  if(mode==="off") return {args:["-nic","none"]};
  if(mode!=="relay" || !["auto","e1000","virtio-net-pci","rtl8139"].includes(adapter))
    throw notice("Invalid Ethernet settings.","Configuración Ethernet no válida.");
  let url;
  try {url=new URL(endpoint);} catch {}
  if(!url || url.username || url.password || url.hash ||
     !(url.protocol==="wss:" || (url.protocol==="ws:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname))))
    throw notice("Use a wss:// gateway, or ws:// on localhost.","Usá wss:// o una URL ws:// en localhost.");
  const model=adapter==="auto" ? (profile==="xp"?"rtl8139":profile==="linux"?"virtio-net-pci":"e1000") : adapter;
  return {websocket:{url:url.href,subprotocol:null},args:["-netdev","socket,id=eth0,connect=127.0.0.1:8888",
    "-device",model+",netdev=eth0,mac=02:00:00:00:00:01,romfile="]};
}
async function boot({profile,ram:requestedRam,cores,gib,iso,bootMode,network="off",adapter="auto",relay,cache=32,target=60}) {
  if(![1,2].includes(cores)||!diskSizes.includes(gib)||!Object.hasOwn(profiles,profile))
    throw notice("Invalid machine configuration.","Configuración no válida.");
  if(![16,32,64].includes(cache) || ![30,60,120].includes(target)) throw notice("Invalid video or CPU setting.","Ajuste de video o CPU no válido.");
  const net=networkOptions(network,adapter,relay,profile);
  diagnostic=profile==="test";shown=true;
  post("phase",{message:"Loading QEMU…",es:"Cargando QEMU…"});
  const direct=profile==="linux" && bootMode!=="bios" ? await rayeBootFiles(iso) : null;
  const ram=guestRam(requestedRam,direct?2047:profiles[profile].ram);
  const names=["bios-256k.bin","vgabios-stdvga.bin","kvmvapic.bin",...(diagnostic?["probe.bin"]:[]),...(direct?["linuxboot_dma.bin"]:[])];
  const [binary,roms]=await Promise.all([getEngine(),Promise.all(names.map(name=>getFile(new URL("./rom/"+name,import.meta.url))))]);
  // QEMU maps boot files with mmap. MEMFS needs real byte-backed files for these two images.
  // The multi-gigabyte installation ISO stays file-backed and is read by sector.
  const bootImages=direct ? await Promise.all([direct.kernel.arrayBuffer(),direct.initrd.arrayBuffer()]) : null;
  const memory=engineMemory(binary,ram);
  if(!diagnostic) {
    if(!navigator.storage?.getDirectory) throw notice("This browser does not support persistent local disks.","Este navegador no ofrece discos locales persistentes.");
    disk=await openDisk(profile,gib,!!iso);
  }
  // Raye uses the kernel's software bit count on this wasm TCG build.
  // Its POPCNT path miscounts netlink operation flags during genl_init.
  const cpu=direct ? "max,-popcnt" : "max";
  const args=["-machine","pc","-accel","tcg,tb-size="+cache,"-cpu",cpu,"-smp",String(cores),...ramArgs(ram),"-L","/rom","-display","none","-vga","std",...net.args,...(direct?["-chardev","ringbuf,id=bootlog,size=65536","-serial","chardev:bootlog"]:["-serial","none"]),"-monitor","none","-qmp","stdio","-usb","-device","usb-tablet"];
  if(diagnostic) args.push("-drive","file=/rom/probe.img,if=floppy,format=raw,readonly=on","-boot","order=a","-debugcon","file:/probe.log");
  else {
    args.push("-drive","file=/disk.raw,format=raw,if=ide,index=0");
    if(direct) args.push("-device","virtio-scsi-pci,id=live-scsi,romfile=",
      "-drive","file=/cd.iso,if=none,id=live-iso,format=raw,media=cdrom,readonly=on",
      "-device","scsi-cd,drive=live-iso,bus=live-scsi.0","-boot","order=c");
    else if(iso) args.push("-drive","file=/cd.iso,format=raw,media=cdrom,if=ide,index=2,readonly=on","-boot","order=c,once=d");
    else args.push("-boot","order=c");
    if(direct) {
      args.push("-kernel","/vmlinuz","-initrd","/initrd","-append","boot=casper noprompt nopersistent raye.try vga=normal console=ttyS0,115200 console=tty0 ---");
    }
  }
  let stderr="";
  const logError=line=>{lastError=String(line).slice(-500);console.warn("QEMU:",lastError);};
  post("phase",{message:direct?"Loading the Raye kernel…":"Starting BIOS…",es:direct?"Cargando el kernel de Raye…":"Iniciando la BIOS…"});
  monitor=new Monitor(async()=>{
    try {
      await monitor.command("qmp_capabilities",{},90000);
      clearTimeout(bootTimer);active=true;post("running",{gib:disk?.gib,ram,direct:!!direct});
      if(direct) watchKernel().catch(error=>console.warn("Guest serial:",error.message));
      await capture(target);
    }catch(e){finish(lastError?Error(lastError):e);}
  },event=>{if(event.event==="SHUTDOWN")post("phase",{message:"Shutting down…",es:"Apagando…"});});
  bootTimer=setTimeout(()=>finish(lastError?Error(lastError):notice("QEMU did not start its monitor. Try less memory or an up-to-date desktop browser.","QEMU no inició el monitor. Probá con menos memoria o con un navegador de escritorio actualizado.")),120000);
  moduleInstance=await startQemu({
    ...((target===120 || direct) ? {onVbeRegisters(address){moduleInstance.vbeRegisterAddress=address;}} : {}),
    taskMailbox:!!direct, websocket:net.websocket,
    onRuntimeInitialized() {
      if(net.websocket) {
        net.websocket.on("open",()=>post("network",{state:"up"}));
        net.websocket.on("error",()=>post("network",{state:"down"}));
        net.websocket.on("close",()=>post("network",{state:"down"}));
      }
    },
    wasmMemory:memory,wasmBinary:binary,arguments:args,pty:monitor,mainScriptUrlOrBlob:new URL("qemu.mjs",runtime).href,
    locateFile:name=>new URL(name,runtime).href,
    preRun:[mod=>{
      moduleInstance=mod;
      const fs=mod.FS;fs.mkdir("/rom");
      names.forEach((name,i)=>{
        if(name==="probe.bin") {
          const floppy=new Uint8Array(1474560);floppy.set(roms[i]);fs.writeFile("/rom/probe.img",floppy);
        } else fs.writeFile("/rom/"+name,roms[i]);
      });
      if(!diagnostic){disk.mount(fs);if(iso) attachIso(fs,iso,!!direct);}
      if(bootImages) {
        fs.writeFile("/vmlinuz",new Uint8Array(bootImages[0]),{canOwn:true});
        fs.writeFile("/initrd",new Uint8Array(bootImages[1]),{canOwn:true});
      }
      // QMP's stdio chardev is nonblocking. If it drains the queue between
      // poll and read, EAGAIN returns control to QEMU's device loop. A blocking
      // PTY read here would also stop timers, video and subsequent QMP replies.
      const tty=mod.TTY.stream_ops;
      const read=tty.read;
      if(direct) tty.read=(stream,buffer,offset,length)=>{
        if(length && !monitor.readable) throw new fs.ErrnoError(6); // WASI EAGAIN
        return read(stream,buffer,offset,length);
      };
      const poll=tty.poll;
      mod.TTY.stream_ops.poll=(stream,timeout)=>monitor.readable?poll(stream,timeout):4;
    }],
    stderr:byte=>{
      if(byte===10){if(stderr)logError(stderr);stderr="";}
      else if(Number.isInteger(byte))stderr=(stderr+String.fromCharCode(byte)).slice(-500);
    },
    printErr:logError,
    onAbort:why=>finish(Error(lastError || String(why))),
    onExit:code=>finish(code?(lastError?Error(lastError):notice("QEMU exited with an error.","QEMU terminó con error.")):null)
  });
}
self.onmessage=async({data})=>{
  try{
    if(data.type==="start"){await boot(data);return;}
    if(data.type==="visible"){shown=data.value;return;}
    if(data.type==="painted"){transferBuffer=data.buffer;frameInFlight=false;acknowledgeFrame?.();acknowledgeFrame=null;return;}
    if(data.type==="force"){if(active) await monitor.command("quit");finish();return;}
    if(!active)return;
    if(data.type==="power")await monitor.command("system_powerdown");
    if(data.type==="input")await monitor.command("input-send-event",{events:data.events});
  }catch(e){
    if (active && (data.type==="power" || data.type==="input")) {
      post("controlError",{message:e.message,es:e.es});return;
    }
    finish(e);
  }
};
