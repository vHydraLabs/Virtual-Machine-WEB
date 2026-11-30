const {chromium}=require("playwright");
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:["--enable-unsafe-swiftshader"]});
  try {
    const page=await browser.newPage();
    page.on("console",msg=>{if (msg.type()==="warning" || msg.type()==="error" || msg.text().startsWith("Guest serial")) console.log(msg.text());});
    page.on("pageerror",console.error);
    // Inspect the actual worker module. Service workers can serve its dependencies
    // without going through Playwright's request routing.
    page.on("worker",async worker=>{
      if(!worker.url().endsWith("/vm.mjs")) return;
      try {await worker.evaluate(async()=>{
        const {Monitor}=await import("./monitor.mjs");
        const command=Monitor.prototype.command;
        let next=0;
        Monitor.prototype.command=async function(name,...args) {
          const result=await command.call(this,name,...args);
          if(name==="ringbuf-read" && result)console.warn("Guest serial",result);
          if(name==="ringbuf-read" && Date.now()>next) {
            next=Date.now()+30000;
            command.call(this,"human-monitor-command",{"command-line":"info registers"},null).then(regs=>{
              console.warn("Guest CPU",regs.split("\n").slice(0,9).join(" "));
            }).catch(console.warn);
          }
          return result;
        };
        const {VgaDisplay}=await import("./vga.mjs");
        const frame=VgaDisplay.prototype.getFrame;
        let nextScreen=0, textBootSeen=false;
        VgaDisplay.prototype.getFrame=async function(){
          const result=await frame.call(this);
          if(!textBootSeen && result && this.textSignature && this.vram){
            const heap=this.module.HEAPU8;
            const line=Array.from({length:2000},(_,i)=>String.fromCharCode(heap[this.vram+i*4])).join("");
            if(/Linux version |\[\s*\d+\.\d+\]/.test(line)) {
              textBootSeen=true; console.warn("Raye kernel output reached the VGA text framebuffer");
            }
          }
          if(this.vram && Date.now()>nextScreen){
            nextScreen=Date.now()+30000;
            const heap=this.module.HEAPU8;
            console.warn("Guest VGA text",Array.from({length:2000},(_,i)=>{
              const c=heap[this.vram+i*4];return c>=32&&c<127?String.fromCharCode(c):" ";
            }).join("").replace(/ +/g," ").slice(0,1600));
          }
          return result;
        };
      });}catch(error){console.log("Worker diagnostics:",error.message);}
    });
    await page.goto("http://127.0.0.1:8181/");
    await page.waitForSelector("#start:enabled");
    await page.locator("#iso").setInputFiles(process.env.HYDRA_RAYE_ISO);
    await page.click("#start");
    const cdp=await browser.newBrowserCDPSession();
    const sessions=new Set();
    cdp.on("Target.receivedMessageFromTarget",async ({sessionId,message})=>{
      const reply=JSON.parse(message);
      if(reply.method!=="Debugger.paused" || !sessions.has(sessionId)) return;
      console.log("Boot stall sample",sessionId,reply.params.callFrames.slice(0,18).map(f=>[f.functionName,f.location.columnNumber]));
      await cdp.send("Target.sendMessageToTarget",{sessionId,message:JSON.stringify({id:3,method:"Debugger.resume"})}).catch(()=>{});
    });
    const sample=setTimeout(async()=>{
      try {
        console.log("Console status",await page.locator("#fps").textContent(),await page.locator("#bootLines").textContent().then(s=>s.slice(-1000)));
        for(const target of (await cdp.send("Target.getTargets")).targetInfos.filter(t=>t.type==="worker")) {
          const {sessionId}=await cdp.send("Target.attachToTarget",{targetId:target.targetId,flatten:false});
          sessions.add(sessionId);
          for(const [id,method] of [[1,"Debugger.enable"],[2,"Debugger.pause"]])
            await cdp.send("Target.sendMessageToTarget",{sessionId,message:JSON.stringify({id,method})});
        }
      }catch(error){console.log("Worker sample:",error.message);}
    },150000);
    sample.unref();
    await page.waitForFunction(()=>document.body.dataset.kernelStage==="userspace" || document.querySelector("#error").textContent,null,{timeout:480000});
    const error=await page.locator("#error").textContent();
    if(error) throw Error(error);
    const serial=await page.locator("#bootLines").innerText();
    if(!await page.locator("#bootLog").isVisible() || !/Run \/init as init process|systemd\[1\]/.test(serial))
      throw Error("Expected the guest's userspace milestone in the visible boot log.");
    console.log("Raye Linux amd64 ejecutó /init desde su ISO oficial con la RAM automática.");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
