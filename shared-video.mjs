// The guest and browser share QEMU's fixed memory. Each uploaded page has a
// private snapshot so a guest write during upload is picked up on a later draw.
function changedRows(live,saved,stride) {
  let first=0,last=live.length;
  while(first<last && live[first]===saved[first]) first++;
  if(first===last) return null;
  while(last>first && live[last-1]===saved[last-1]) last--;
  const bytes=live.BYTES_PER_ELEMENT;
  return [Math.floor(first*bytes/stride),Math.ceil(last*bytes/stride)];
}

export class SharedDisplay {
  constructor(draw,onError) {
    this.draw=draw;this.onError=onError;this.pages=[];
    this.tick=this.tick.bind(this);
  }
  set(layout) {
    const {width,height,format,offset,target}=layout;
    this.period=1000/target;
    const memory=layout.memory || this.memory;
    if(this.width!==width || this.height!==height || this.format!==format || this.memory!==memory) {
      this.pages=[];this.shown=null;
    }
    this.regs=layout.regs ? new Uint16Array(memory,layout.regs,10) : null;
    this.vram=layout.vram;this.capacity=layout.capacity;
    this.stride=width*(format==="bgrx"?4:3);
    Object.assign(this,{width,height,format,memory,offset});
    this.resume();
  }
  stop() {
    clearTimeout(this.request);this.request=0;
    this.pages=[];this.shown=this.regs=this.memory=null;
  }
  resume() {
    if(this.memory && !this.request && !document.hidden) {
      this.next=performance.now();
      this.request=setTimeout(this.tick,0);
    }
  }
  tick() {
    this.request=0;
    if(document.hidden || !this.memory) return;
    try{this.paint();}catch(error){this.stop();this.onError(error);return;}
    const now=performance.now(), period=this.period;
    // Advance past missed deadlines. Waiting uses only the remaining budget.
    this.next+=Math.max(1,Math.floor((now-this.next)/period)+1)*period;
    this.request=setTimeout(this.tick,Math.max(0,this.next-now));
  }
  address(size) {
    if(!this.regs) return this.offset;
    const r=this.regs,bpp=this.stride/this.width;
    if(!(Atomics.load(r,4)&1) || Atomics.load(r,1)!==this.width || Atomics.load(r,2)!==this.height ||
      Atomics.load(r,3)!==bpp*8 || (Atomics.load(r,6)||this.width)!==this.width) return null;
    const offset=Atomics.load(r,9)*this.stride+Atomics.load(r,8)*bpp;
    return offset+size<=this.capacity ? this.vram+offset : null;
  }
  paint() {
    const size=this.stride*this.height,at=this.address(size);
    if(at===null) return;
    let page=this.shown?.at===at ? this.shown : this.pages.find(p=>p.at===at);
    if(!page) {
      // Reuse the non-visible slot if the guest cycles through more than two pages.
      if(this.pages.length<2) {
        const bytes=new Uint8Array(size);
        page={slot:this.pages.length,bytes,words:size%4===0 ? new Uint32Array(bytes.buffer) : null};
        this.pages.push(page);
      } else page=this.pages.find(p=>p!==this.shown);
      page.at=at;page.valid=false;
      page.live=new Uint8Array(this.memory,at,size);
      page.liveWords=at%4===0 && page.words ? new Uint32Array(this.memory,at,size/4) : null;
    }
    const live=page.liveWords || page.live;
    const saved=p=>page.liveWords ? p.words : p.bytes;
    if(this.shown && page!==this.shown && !changedRows(live,saved(this.shown),this.stride)) return;
    const damage=page.valid ? changedRows(live,saved(page),this.stride) : [0,this.height];
    if(!damage && page===this.shown) return;
    const [top,end]=damage || [0,0];
    const offset=top*this.stride;
    if(damage) page.bytes.set(page.live.subarray(offset,end*this.stride),offset);
    this.draw({width:this.width,height:this.height,format:this.format,slot:page.slot,
      top,rows:end-top,buffer:page.bytes.buffer,byteOffset:offset});
    page.valid=true;this.shown=page;
  }
}
