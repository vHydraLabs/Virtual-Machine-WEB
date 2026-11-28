// QEMU uses its standard QMP protocol over the port's virtual terminal.
export class Monitor {
  constructor(onGreeting,onEvent) {
    this.onGreeting=onGreeting;this.onEvent=onEvent;
    this.bytes=[];this.pending=new Map();this.listeners=new Set();this.line="";this.sequence=0;
    this.decoder=new TextDecoder();this.encoder=new TextEncoder();this.writable=true;
  }
  get readable(){return this.bytes.length>0;}
  read(count){return this.bytes.splice(0,count);}
  onReadable(callback){this.listeners.add(callback);return {dispose:()=>this.listeners.delete(callback)};}
  onSignal(){return {dispose(){}};}
  ioctl(command) {
    if(command==="TIOCGWINSZ") return [80,25];
    return {iflag:0,oflag:0,cflag:0,lflag:0,cc:new Uint8Array(32)};
  }
  write(bytes) {
    this.line+=this.decoder.decode(Uint8Array.from(bytes),{stream:true});
    let cut;
    while((cut=this.line.indexOf("\n"))>=0) {
      const text=this.line.slice(0,cut).trim();this.line=this.line.slice(cut+1);
      if(!text.startsWith("{")) continue;
      let reply;try{reply=JSON.parse(text);}catch{continue;}
      if(reply.QMP){queueMicrotask(this.onGreeting);continue;}
      if(reply.event){this.onEvent(reply);continue;}
      const request=this.pending.get(reply.id);
      if(!request) continue;
      clearTimeout(request.timer);this.pending.delete(reply.id);
      if(reply.error) request.reject(Error(reply.error.desc));else request.resolve(reply.return);
    }
  }
  command(name,args={}) {
    const id=++this.sequence;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error("QEMU dejó de responder a "+name+"."));},15000);
      this.pending.set(id,{resolve,reject,timer});
      this.bytes.push(...this.encoder.encode(JSON.stringify({execute:name,arguments:args,id})+"\n"));
      for(const notify of this.listeners) notify();
    });
  }
}
export function ppmFrame(bytes) {
  let p=0;
  function word() {
    while(p<bytes.length) {
      if(bytes[p]===35) {while(p<bytes.length&&bytes[p]!==10)p++;}
      else if(bytes[p]<=32)p++;else break;
    }
    const start=p;while(p<bytes.length&&bytes[p]>32)p++;
    return String.fromCharCode(...bytes.subarray(start,p));
  }
  if(word()!=="P6") throw Error("Formato de pantalla desconocido.");
  const width=Number(word()),height=Number(word()),max=word();
  if(max!=="255" || width<=0 || height<=0 || width*height>16777216) throw Error("Pantalla fuera de rango.");
  if(bytes[p]===13&&bytes[p+1]===10)p+=2;else p++;
  if(bytes.length-p!==width*height*3) throw Error("Captura incompleta.");
  return {width,height,rgb:bytes.subarray(p)};
}
