// A real-mode guest writes a band of VGA memory or flips between two VBE pages.
// The PIT is set to ~229 Hz so the guest can supply more than 120 changes/s.
const fs=require("node:fs");
const {chromium}=require("playwright");
const os=require("node:os");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),"hydra-video-"));
const floppy="dist/rom/probe.bin";
const original=fs.readFileSync(floppy);

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,
    args:["--enable-unsafe-swiftshader","--disable-gpu-vsync","--disable-frame-rate-limit"]});
  try {
    for(const name of ["stripe","flip"]) {
      const object=path.join(scratch,"probe.o");
      execFileSync("as",["--32","--defsym","FLIP="+Number(name==="flip"),"scripts/video-probe.S","-o",object]);
      execFileSync("objcopy",["-O","binary","-j",".text",object,floppy]);
      const page=await browser.newPage();
      try {
        await page.addInitScript(()=>{
          const times=[],distinct=[];
          const gl=WebGL2RenderingContext.prototype;
          const bind=gl.bindTexture, upload=gl.texSubImage2D, draw=gl.drawArrays;
          let bound,last;
          const markers=new WeakMap();
          gl.bindTexture=function(target,texture){
            if(target===this.TEXTURE_2D) bound=texture;
            return bind.call(this,target,texture);
          };
          gl.texSubImage2D=function(...args){
            const pixels=args[8];
            if(bound && args[2]===0 && args[3]===0 && pixels instanceof Uint8Array && pixels.length>=2)
              markers.set(bound,pixels[0] | pixels[1]<<8);
            return upload.apply(this,args);
          };
          gl.drawArrays=function(...args){
            const result=draw.apply(this,args);
            if(this.canvas.width===1024 && this.canvas.height===768) {
              const t=performance.now(), marker=markers.get(bound);
              times.push(t);
              if(marker!==undefined && marker!==last) {distinct.push(t);last=marker;}
            }
            return result;
          };
          window.drawTimes=times;window.distinctTimes=distinct;
          let memory,vram;
          window.guestCounter=()=>memory ? new Uint16Array(memory,vram,1)[0] : null;
          const WorkerImpl=window.Worker;
          window.Worker=class extends WorkerImpl {
            constructor(...args){
              super(...args);
              this.addEventListener("message",({data})=>{
                if(data.type==="sharedDisplay") {memory=data.memory || memory; vram=data.vram;}
                if(data.type==="sharedDisplay" && data.memory) window.benchShared=!!data.regs;
                if(data.type==="sharedDisplay" && data.regs) window.benchShared=true;
              });
            }
          };
        });
        await page.goto("http://127.0.0.1:8181/");
        await page.waitForSelector("#start:enabled");
        await page.locator("details").filter({has:page.locator("#target")}).locator("summary").click();
        await page.selectOption("#target",process.env.CAPTURE_HZ || "120");
        await page.click("#start");
        await page.waitForFunction(()=>window.drawTimes.length>2 || document.querySelector("#error").textContent,null,{timeout:90000});
        const error=await page.locator("#error").textContent();
        if(error) throw Error(error);
        await page.waitForTimeout(2000);
        const start=await page.evaluate(()=>({time:performance.now(),counter:window.guestCounter()}));
        await page.waitForTimeout(30000);
        const result=await page.evaluate(start=>{
          const end=performance.now(),times=window.distinctTimes.filter(t=>t>=start.time);
          const gaps=times.slice(1).map((t,i)=>t-times[i]).sort((a,b)=>a-b);
          const counter=start.counter==null ? null : (window.guestCounter()-start.counter)&65535;
          const windows=Array.from({length:30},(_,i)=>times.filter(t=>t>=start.time+1000*i && t<start.time+1000*(i+1)).length);
          return {minOneSecond:Math.min(...windows),submitted:window.drawTimes.filter(t=>t>=start.time).length,
            guestTicksHz:counter==null ? null : counter*1000/(end-start.time),liveRegisters:!!window.benchShared,frames:times.length,seconds:(end-start.time)/1000,fps:times.length*1000/(end-start.time),
            p95ms:gaps[Math.ceil(gaps.length*.95)-1]};
        },start);
        console.log(name,JSON.stringify(result));
        if(result.frames<3 || (process.env.EXPECT_SHARED==="1" && !result.liveRegisters))
          throw Error("Missing animated guest pixels or live VGA register mapping");
        if(name==="flip" && process.env.EXPECT_SHARED==="1") {
          // Read the rendered background outside the animated band, after timing ends.
          const colors=await page.evaluate(async()=>{
            const screen=document.querySelector("#screen"),gl=screen.getContext("webgl2");
            const p=new Uint8Array(4),colors=new Set();
            for(let i=0;i<120 && colors.size<2;i++){
              gl.readPixels(20,20,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);
              colors.add(p[0]);await new Promise(r=>setTimeout(r,13));
            }
            return Array.from(colors);
          });
          console.log("Rendered background page values",colors);
          if(!colors.includes(0) || !colors.includes(119)) throw Error("Expected both real VGA pages on the canvas");
        }
      } finally {await page.close();}
    }
  } finally {fs.writeFileSync(floppy,original);fs.rmSync(scratch,{recursive:true,force:true});await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
