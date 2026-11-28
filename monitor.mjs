import {notice} from "./locale.mjs";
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
  command(name,args={},timeout=15000) {
    const id=++this.sequence;
    return new Promise((resolve,reject)=>{
      const timer=timeout==null ? null : setTimeout(()=>{this.pending.delete(id);reject(notice(`QEMU stopped responding to ${name}.`,`QEMU dejó de responder a ${name}.`));},timeout);
      this.pending.set(id,{resolve,reject,timer});
      this.bytes.push(...this.encoder.encode(JSON.stringify({execute:name,arguments:args,id})+"\n"));
      for(const notify of this.listeners) notify();
    });
  }
}
