import {notice} from "./locale.mjs";
// Standard VGA PCI BAR 0 holds VRAM. BAR 2 exposes Bochs VBE's 16-bit display registers.
const ega = [
  0x000000,0x0000aa,0x00aa00,0x00aaaa,0xaa0000,0xaa00aa,0xaa5500,0xaaaaaa,
  0x555555,0x5555ff,0x55ff55,0x55ffff,0xff5555,0xff55ff,0xffff55,0xffffff
];
const planarModes={0x0d:[320,200],0x0e:[640,200],0x10:[640,350],0x12:[640,480]};
const word = (bytes,at) => bytes[at] | bytes[at+1]<<8;

// QEMU screendump writes a P6 header followed immediately by packed RGB.
function screenshot(bytes) {
  let end=0,lines=0;
  while(end<bytes.length && end<96 && lines<3) {
    if(bytes[end++]===10) lines++;
  }
  const header=String.fromCharCode(...bytes.subarray(0,end));
  const match=/^P6\r?\n(\d+) (\d+)\r?\n255\r?\n$/.exec(header);
  if(!match) throw Error("Invalid QEMU screenshot header");
  const width=Number(match[1]),height=Number(match[2]);
  if(!width || !height || width*height*3!==bytes.length-end) throw Error("Invalid QEMU screenshot dimensions");
  return {width,height,rgb:bytes.subarray(end)};
}

export class VgaDisplay {
  constructor(module,monitor,modeInterval=200) {
    this.modeInterval=modeInterval;
    this.module=module; this.monitor=monitor; this.nextProbe=0; this.nextMode=0; this.state="waiting";
  }
  async hostAddress(physical) {
    const line=await this.monitor.command("human-monitor-command",{"command-line":"gpa2hva 0x"+physical.toString(16)},null);
    const match=/\bis (0x[0-9a-f]+)\s*$/i.exec(line);
    if (!match) throw notice("QEMU could not map video memory.","QEMU no pudo mapear la memoria de video.");
    return Number(match[1]);
  }
  async discover() {
    const pci=await this.monitor.command("query-pci",{},null);
    const vga=pci.flatMap(bus=>bus.devices).find(d=>d.class_info.class===0x300);
    const fb=vga?.regions.find(r=>r.bar===0),regs=vga?.regions.find(r=>r.bar===2);
    if (!fb || !regs || fb.address<=0 || regs.address<=0) return;
    this.vram=await this.hostAddress(fb.address);
    this.ram=await this.hostAddress(0);
    this.capacity=fb.size; this.registerAddress=regs.address+0x500;
  }
  async compatibilityFrame() {
    this.textSignature=null;
    this.lastPlanar=null;
    if(performance.now()<this.nextScreenshot) return;
    const path="/vga-fallback.ppm", fs=this.module.FS;
    try {
      await this.monitor.command("screendump",{filename:path},5000);
      const frame=screenshot(fs.readFile(path));
      this.state="compatibility";
      this.nextScreenshot=performance.now()+250;
      return frame;
    } catch (error) {
      if(this.state!=="unsupported") console.warn("QEMU compatibility display:",error.message);
      this.state="unsupported";
      this.nextScreenshot=performance.now()+2000;
    } finally {
      if(fs.analyzePath(path).exists) fs.unlink(path);
    }
  }
  async getFrame() {
    const now=performance.now();
    if (!this.vram) {
      if (now<this.nextProbe) return;
      this.nextProbe=now+250;
      await this.discover();
      if (!this.vram) return;
    }
    if(this.registerView) {
      this.mode.set(this.registerView);
    } else if (now>=this.nextMode) {
      this.nextMode=now+(this.packed ? this.modeInterval : 200);
      await this.monitor.command("pmemsave",{val:this.registerAddress,size:20,filename:"/vbe.reg"},null);
      this.mode=this.module.FS.readFile("/vbe.reg");
      const hint=this.module.vbeRegisterAddress, heap=this.module.HEAPU8;
      if(hint>0 && !(hint%2) && hint+20<=heap.length && (word(this.mode,0)&0xfff0)===0xb0c0 && (word(this.mode,8)&1)) {
        const candidate=heap.subarray(hint,hint+20);
        if([0,2,4,6,8,12].every(at=>word(candidate,at)===word(this.mode,at))) this.registerView=candidate;
      }
    }
    const heap=this.module.HEAPU8, mode=this.mode;
    this.packed=false;
    if (word(mode,8)&1) {
      const width=word(mode,2),height=word(mode,4),depth=word(mode,6);
      const bytes=Math.ceil(depth/8),stride=(word(mode,12)||width)*bytes;
      const offset=word(mode,18)*stride+word(mode,16)*bytes;
      this.lastPlanar=null;
      if (!width || !height || ![15,16,24,32].includes(depth) || offset+(height-1)*stride+width*bytes>this.capacity) return this.compatibilityFrame();
      this.state="ready";
      this.textSignature=null;
      if (bytes>=3 && stride===width*bytes) {
        this.packed=true;
        const start=this.vram+offset;
        return {width,height,rgb:heap.subarray(start,start+height*stride),format:bytes===4?"bgrx":"bgr"};
      }
      const out=this.output(width,height);
      for (let y=0,j=0;y<height;y++) {
        let src=this.vram+offset+y*stride;
        for (let x=0;x<width;x++,src+=bytes) {
          if (bytes===2) {
            const v=word(heap,src), g=depth===16?63:31;
            out[j++]=((v>>(depth===16?11:10))&31)*255/31;
            out[j++]=((v>>5)&g)*255/g; out[j++]=(v&31)*255/31;
          } else {out[j++]=heap[src+2];out[j++]=heap[src+1];out[j++]=heap[src];}
        }
      }
      this.textSignature=null;
      return {width,height,rgb:out};
    }
    const bda=this.ram, legacy=heap[bda+0x449];
    // BIOS modes 0Dh–12h store one bit per color plane. QEMU keeps the
    // four plane bytes adjacent for each group of eight horizontal pixels.
    const planar=planarModes[legacy];
    if (planar) {
      this.state="ready"; this.textSignature=null;
      const [width,height]=planar, out=this.output(width,height);
      const groups=width*height/8;
      const full=!this.lastPlanar || this.lastPlanar.mode!==legacy;
      if (full) this.lastPlanar={mode:legacy,planes:new Uint32Array(groups)};
      let changed=false;
      const livePlanes=new Uint32Array(heap.buffer,this.vram,groups);
      for(let group=0;group<groups;group++) {
        const planes=livePlanes[group];
        if (!full && this.lastPlanar.planes[group]===planes) continue;
        this.lastPlanar.planes[group]=planes; changed=true;
        let j=group*8*3;
        const src=this.vram+group*4;
        const p0=heap[src],p1=heap[src+1],p2=heap[src+2],p3=heap[src+3];
        for(let mask=128;mask;mask>>=1) {
          const index=(p0&mask?1:0)|(p1&mask?2:0)|(p2&mask?4:0)|(p3&mask?8:0);
          const color=ega[index];
          out[j++]=color>>16;out[j++]=(color>>8)&255;out[j++]=color&255;
        }
      }
      if (changed) return {width,height,rgb:out};
      return;
    }
    this.lastPlanar=null;
    if (![0,1,2,3,7].includes(legacy)) return this.compatibilityFrame();
    const cols=word(heap,bda+0x44a), rows=heap[bda+0x484]+1, ch=word(heap,bda+0x485);
    if (!cols || cols>160 || !rows || rows>100 || !ch || ch>32) return;
    this.state="ready";
    const width=cols*9, height=rows*ch, base=this.vram+2*word(heap,bda+0x44e);
    const out=this.output(width,height), size=cols*rows;
    const layout=width+"x"+height;
    if (this.textSignature!==layout) {
      this.cells=new Int32Array(size).fill(-1); this.textSignature=layout;
    }
    let changed=false;
    for (let n=0;n<size;n++) {
      const cell=word(heap,base+n*4);
      if (this.cells[n]===cell) continue;
      this.cells[n]=cell; changed=true;
      const code=cell&255, fg=ega[(cell>>8)&15], bg=ega[(cell>>12)&7];
      const dst=((Math.floor(n/cols)*ch)*width+(n%cols)*9)*3;
      for (let row=0;row<ch;row++) {
        const bits=heap[this.vram+2+code*128+row*4];
        let j=dst+row*width*3;
        for (let col=0;col<9;col++) {
          const ink=col<8 ? bits&(128>>col) : code>=0xc0&&code<=0xdf&&(bits&1);
          const color=ink?fg:bg;
          out[j++]=color>>16;out[j++]=(color>>8)&255;out[j++]=color&255;
        }
      }
    }
    if (changed) return {width,height,rgb:out};
  }
  output(w,h) {
    if (!this.rgb || this.rgb.length!==w*h*3) this.rgb=new Uint8Array(w*h*3);
    return this.rgb;
  }
}
