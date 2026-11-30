// Packed VBE surfaces live in QEMU's fixed, shared WebAssembly memory.
// Keep the last uploaded pixels private so comparison and upload use the
// same snapshot even while the guest changes video memory.
export class SharedDisplay {
  constructor(draw, onError) {
    this.draw=draw;
    this.onError=onError;
    this.tick=this.tick.bind(this);
  }
  set(layout) {
    const {width,height,format,offset}=layout;
    const memory=layout.memory || this.memory;
    const stride=width*(format==="bgrx"?4:3);
    const size=height*stride;
    const changed=this.width!==width || this.height!==height ||
      this.format!==format || this.memory!==memory;
    this.live=new Uint8Array(memory,offset,size);
    this.words=offset%4===0 && size%4===0 ? new Uint32Array(memory,offset,size/4) : null;
    if(changed) {
      this.snapshot=new Uint8Array(size);
      this.priorWords=size%4===0 ? new Uint32Array(this.snapshot.buffer) : null;
      this.full=true;
    }
    this.regs=layout.regs ? new Uint16Array(memory,layout.regs,10) : null;
    this.vram=layout.vram;this.capacity=layout.capacity;
    Object.assign(this,{width,height,format,memory,stride});
    if(!this.request) {this.next=0;this.request=requestAnimationFrame(this.tick);}
  }
  stop() {
    cancelAnimationFrame(this.request);
    this.request=0;this.regs=null;this.memory=this.live=this.words=this.snapshot=this.priorWords=null;
  }
  tick(time) {
    this.request=requestAnimationFrame(this.tick);
    const period=1000/120;
    if(this.next && time+.5<this.next) return;
    this.next=this.next ? this.next+Math.max(1,Math.floor((time+.5-this.next)/period)+1)*period : time+period;
    try {this.paint();} catch(error){this.stop();this.onError(error);}
  }
  paint() {
    if(this.regs) {
      const r=this.regs, bpp=this.stride/this.width;
      if(!(Atomics.load(r,4)&1) || Atomics.load(r,1)!==this.width || Atomics.load(r,2)!==this.height ||
        Atomics.load(r,3)!==bpp*8 || (Atomics.load(r,6)||this.width)!==this.width) return;
      const offset=Atomics.load(r,9)*this.stride+Atomics.load(r,8)*bpp;
      const size=this.snapshot.length;
      if(offset+size>this.capacity) return;
      const at=this.vram+offset;
      if(at!==this.live.byteOffset) {
        this.live=new Uint8Array(this.memory,at,size);
        this.words=at%4===0 && size%4===0 ? new Uint32Array(this.memory,at,size/4) : null;
      }
    }
    let top=0,end=this.height;
    if(!this.full) {
      const live=this.words || this.live, saved=this.words ? this.priorWords : this.snapshot;
      let first=0,last=live.length;
      while(first<last && live[first]===saved[first]) first++;
      if(first===last) return;
      while(last>first && live[last-1]===saved[last-1]) last--;
      const bytes=live.BYTES_PER_ELEMENT;
      top=Math.floor(first*bytes/this.stride);
      end=Math.ceil(last*bytes/this.stride);
    }
    this.full=false;
    const at=top*this.stride;
    this.snapshot.set(this.live.subarray(at,end*this.stride),at);
    this.draw({width:this.width,height:this.height,format:this.format,top,rows:end-top,
      buffer:this.snapshot.buffer,byteOffset:at});
  }
}
