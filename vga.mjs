import {notice} from "./locale.mjs";
// Standard VGA PCI BAR 0 holds VRAM. BAR 2 exposes Bochs VBE's 16-bit display registers.
const ega = [
  0x000000,0x0000aa,0x00aa00,0x00aaaa,0xaa0000,0xaa00aa,0xaa5500,0xaaaaaa,
  0x555555,0x5555ff,0x55ff55,0x55ffff,0xff5555,0xff55ff,0xffff55,0xffffff
];
const planarModes={0x0d:[320,200],0x0e:[640,200],0x10:[640,350],0x12:[640,480]};
const word = (bytes,at) => bytes[at] | bytes[at+1]<<8;

// Offsets in the pinned wasm32 VGACommonState (also used by the MMIO hook).
// Validate the VRAM pointer against QMP before reading private device fields.
const vgaOffsets={vram:4,graphics:890,attribute:1147,crtc:1173,dac8:1440,palette:1444,vbe:2302};
const dacByte=value=>((value&63)<<2)|((value&1)*3);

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
  compatibilityFrame(legacy, indexedVbe=false) {
    this.textSignature=null;
    this.lastPlanar=null;
    const heap=this.module.HEAPU8;
    const base=this.module.vbeRegisterAddress-vgaOffsets.vbe;
    const unavailable=()=>{
      if(this.state!=="unsupported" && Number.isInteger(base)) {
        const sample=Array.from(heap.subarray(base,base+2310));
        const signatures=[[95,79,80],[95,79],[0,0,0,0,0,42,0,42,0],[0,0,0,0,0,0xa5],[0,0,0,0,0x40],[0,0,0,0,0,0x40]];
        const indexes=signatures.map(sig=>sample.flatMap((v,i)=>sig.every((c,j)=>sample[i+j]===c)?[i]:[]).slice(0,12));
        console.debug("VGA layout",JSON.stringify({legacy,head:sample.slice(0,12),vram:this.vram,cap:this.capacity,graphics:sample.slice(890,902),cr:sample.slice(1173,1198),indexes}));
      } else if(this.state!=="unsupported") console.debug("VGA layout awaiting a device address",legacy);
      this.state="unsupported";
    };
    if(!Number.isInteger(base) || base<0 || base+vgaOffsets.vbe+20>heap.length ||
       new DataView(heap.buffer,base+vgaOffsets.vram,4).getUint32(0,true)!==this.vram) return unavailable();
    const cr=base+vgaOffsets.crtc,gr=base+vgaOffsets.graphics,ar=base+vgaOffsets.attribute;
    const planar=!indexedVbe && (heap[gr+5]&0x60)===0;
    let width,height,stride,offset;
    if(indexedVbe) {
      width=word(this.mode,2);height=word(this.mode,4);stride=word(this.mode,12)||width;
      offset=word(this.mode,18)*stride+word(this.mode,16);
    } else if(legacy===0x13 && (heap[gr+5]&0x60)===0x40) {
      width=320;height=200;stride=heap[cr+0x13]*8;
      offset=(heap[cr+0x0c]*256+heap[cr+0x0d])*4;
    } else if(planar && legacy===0xff && (heap[gr+6]&1)) {
      // Drivers may program VGA directly and leave FFh in the BIOS data area.
      width=(heap[cr+1]+1)*8;
      height=1+((heap[cr+0x12]) | ((heap[cr+7]&2)<<7) | ((heap[cr+7]&64)<<3));
      stride=heap[cr+0x13]*8;
      offset=(heap[cr+0x0c]*256+heap[cr+0x0d])*4;
      // Only claim the single-scan, linear four-plane layout decoded below.
      if((heap[cr+9]&0x9f) || (heap[cr+0x17]&3)!==3) return unavailable();
    } else return unavailable();
    const rowBytes=planar ? width/2 : width;
    if(!width || !height || width>4096 || height>2160 || stride<rowBytes ||
       offset+(height-1)*stride+rowBytes>this.capacity) return unavailable();
    const now=performance.now();
    if(this.state==="compatibility" && now<this.nextCapture) return;
    this.state="compatibility";
    this.nextCapture=now+1000/15;
    const palette=this.palette || (this.palette=new Uint8Array(768));
    const wideDac=!planar && heap[base+vgaOffsets.dac8]!==0;
    for(let i=0;i<(planar?16:256);i++) {
      let entry=i;
      if(planar) {
        const page=heap[ar+0x14], color=heap[ar+i];
        entry=heap[ar+0x10]&0x80 ? ((page&15)<<4)|(color&15) : ((page&12)<<4)|(color&63);
      }
      for(let c=0;c<3;c++) {
        const value=heap[base+vgaOffsets.palette+entry*3+c];
        palette[i*3+c]=wideDac ? value : dacByte(value);
      }
    }
    const out=this.output(width,height);
    for(let y=0,j=0;y<height;y++) {
      const line=this.vram+offset+y*stride;
      for(let x=0;x<width;x++) {
        let index;
        if(planar) {
          const group=line+(x>>>3)*4,mask=128>>(x&7);
          index=(heap[group]&mask?1:0)|(heap[group+1]&mask?2:0)|
                (heap[group+2]&mask?4:0)|(heap[group+3]&mask?8:0);
        } else index=heap[line+x];
        const color=index*3;
        out[j++]=palette[color];out[j++]=palette[color+1];out[j++]=palette[color+2];
      }
    }
    return {width,height,rgb:out};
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
      if(depth===8) return this.compatibilityFrame(null,true);
      if (!width || !height || ![15,16,24,32].includes(depth) || offset+(height-1)*stride+width*bytes>this.capacity) {this.state="unsupported";return;}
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
    if (![0,1,2,3,7].includes(legacy)) return this.compatibilityFrame(legacy);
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
