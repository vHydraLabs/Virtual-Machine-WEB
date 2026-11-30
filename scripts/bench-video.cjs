// A real-mode guest writes a band of VGA memory or flips between two VBE pages.
// The PIT is set to ~240 Hz so the guest can supply more than 120 changes/s.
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
          const times=[];
          const draw=WebGL2RenderingContext.prototype.drawArrays;
          WebGL2RenderingContext.prototype.drawArrays=function(...args){
            const result=draw.apply(this,args);
            if(this.canvas.width===1024 && this.canvas.height===768) times.push(performance.now());
            return result;
          };
          window.drawTimes=times;
          const raf=window.requestAnimationFrame.bind(window);
          const profile=window.rafProfile=[];
          let regs,memory,vram;
          window.requestAnimationFrame=callback=>raf(stamp=>{
            const begin=performance.now();
            callback(stamp);
            if(callback.name==="bound tick" && document.querySelector("#screen").width===1024) {
              const counter=memory && new Uint16Array(memory,vram,1)[0];
              profile.push([begin,performance.now()-begin,counter]);
            }
          });
          const WorkerImpl=window.Worker;
          window.Worker=class extends WorkerImpl {
            constructor(...args){
              super(...args);
              this.addEventListener("message",({data})=>{
                if(data.type==="sharedDisplay") {memory=data.memory || memory; vram=data.vram; regs=data.regs;}
                if(data.type==="sharedDisplay" && data.memory) window.benchShared=!!data.regs;
                if(data.type==="sharedDisplay" && data.regs) window.benchShared=true;
              });
            }
          };
        });
        await page.goto("http://127.0.0.1:8181/");
        await page.waitForSelector("#start:enabled");
        await page.locator("details").filter({has:page.locator("#target")}).locator("summary").click();
        await page.selectOption("#target","120");
        await page.click("#start");
        await page.waitForFunction(()=>window.drawTimes.length>2 || document.querySelector("#error").textContent,null,{timeout:90000});
        const error=await page.locator("#error").textContent();
        if(error) throw Error(error);
        await page.waitForTimeout(2000);
        const start=await page.evaluate(()=>performance.now());
        await page.waitForTimeout(8000);
        const result=await page.evaluate(start=>{
          const end=performance.now(),times=window.drawTimes.filter(t=>t>=start);
          const gaps=times.slice(1).map((t,i)=>t-times[i]).sort((a,b)=>a-b);
          const raf=window.rafProfile.filter(v=>v[0]>=start);
          const proc=raf.map(v=>v[1]).sort((a,b)=>a-b);
          const counter=raf.length ? (raf[raf.length-1][2]-raf[0][2])&65535 : 0;
          return {rafHz:raf.length*1000/(end-start),p95TickMs:proc[Math.ceil(proc.length*.95)-1],
            guestTicksHz:counter*1000/(end-start),liveRegisters:!!window.benchShared,frames:times.length,seconds:(end-start)/1000,fps:times.length*1000/(end-start),
            p95ms:gaps[Math.ceil(gaps.length*.95)-1]};
        },start);
        console.log(name,JSON.stringify(result));
        if(result.frames<3) throw Error("Missing animated guest frames");
      } finally {await page.close();}
    }
  } finally {fs.writeFileSync(floppy,original);fs.rmSync(scratch,{recursive:true,force:true});await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
