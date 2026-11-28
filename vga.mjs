import {notice} from "./locale.mjs";
// Standard VGA PCI BAR 0 holds VRAM. BAR 2 exposes Bochs VBE's 16-bit display registers.
const ega = [
  0x000000,0x0000aa,0x00aa00,0x00aaaa,0xaa0000,0xaa00aa,0xaa5500,0xaaaaaa,
  0x555555,0x5555ff,0x55ff55,0x55ffff,0xff5555,0xff55ff,0xffff55,0xffffff
];
const word = (bytes,at) => bytes[at] | bytes[at+1]<<8;

export class VgaDisplay {
  constructor(module,monitor) {
    this.module=module; this.monitor=monitor; this.nextProbe=0; this.nextMode=0;
  }
  async hostAddress(physical) {
    const line=await this.monitor.command("human-monitor-command",{"command-line":"gpa2hva 0x"+physical.toString(16)});
    const match=/\bis (0x[0-9a-f]+)\s*$/i.exec(line);
    if (!match) throw notice("QEMU could not map video memory.","QEMU no pudo mapear la memoria de video.");
    return Number(match[1]);
  }
  async discover() {
    const pci=await this.monitor.command("query-pci");
    const vga=pci.flatMap(bus=>bus.devices).find(d=>d.class_info.class===0x300);
    const fb=vga?.regions.find(r=>r.bar===0),regs=vga?.regions.find(r=>r.bar===2);
    if (!fb || !regs || fb.address<=0 || regs.address<=0) return;
    this.vram=await this.hostAddress(fb.address);
    this.ram=await this.hostAddress(0);
    this.capacity=fb.size; this.registerAddress=regs.address+0x500;
  }
  async getFrame() {
    const now=performance.now();
    if (!this.vram) {
      if (now<this.nextProbe) return;
      this.nextProbe=now+250;
      await this.discover();
      if (!this.vram) return;
    }
    if (now>=this.nextMode) {
      this.nextMode=now+200;
      await this.monitor.command("pmemsave",{val:this.registerAddress,size:20,filename:"/vbe.reg"});
      this.mode=this.module.FS.readFile("/vbe.reg");
    }
    const heap=this.module.HEAPU8, mode=this.mode;
    if (word(mode,8)&1) {
      const width=word(mode,2),height=word(mode,4),depth=word(mode,6);
      const bytes=Math.ceil(depth/8),stride=(word(mode,12)||width)*bytes;
      const offset=word(mode,18)*stride+word(mode,16)*bytes;
      if (!width || !height || ![15,16,24,32].includes(depth) || offset+(height-1)*stride+width*bytes>this.capacity) return;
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
    if (![0,1,2,3,7].includes(legacy)) return;
    const cols=word(heap,bda+0x44a), rows=heap[bda+0x484]+1, ch=word(heap,bda+0x485);
    if (!cols || cols>160 || !rows || rows>100 || !ch || ch>32) return;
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
