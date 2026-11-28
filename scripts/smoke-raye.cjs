const {chromium}=require("playwright");
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:["--enable-unsafe-swiftshader"]});
  try {
    const page=await browser.newPage();
    page.on("console",msg=>{if (msg.type()==="warning" || msg.type()==="error" || msg.text().startsWith("Guest serial")) console.log(msg.text());});
    page.on("pageerror",console.error);
    // Print guest serial output from the disposable CI VM for boot diagnostics.
    // The published app reads only startup milestones from this ring buffer.
    await page.context().route("**/monitor.mjs",async route=>{
      const response=await route.fetch();
      const observer=`
        const originalCommand=Monitor.prototype.command;
        let reportAt=0;
        Monitor.prototype.command=async function(name,...args) {
          const value=await originalCommand.call(this,name,...args);
          if (name==="ringbuf-read" && value) console.info("Guest serial",value);
          if(name==="ringbuf-read" && !value && Date.now()>reportAt) {
            reportAt=Date.now()+45000;
            const regs=await originalCommand.call(this,"human-monitor-command",{"command-line":"info registers"});
            console.info("Guest serial (CPU)",regs.split("\\n").slice(0,9).join(" "));
          }
          return value;
        };`;
      await route.fulfill({response,body:await response.text()+observer});
    });
    await page.goto("http://127.0.0.1:8181/");
    await page.waitForSelector("#start:enabled");
    await page.locator("#iso").setInputFiles(process.env.HYDRA_RAYE_ISO);
    await page.click("#start");
    await page.waitForFunction(()=>document.body.dataset.kernelStage==="userspace" || document.querySelector("#error").textContent,null,{timeout:480000});
    const error=await page.locator("#error").textContent();
    if(error) throw Error(error);
    console.log("Raye Linux amd64 ejecutó /init desde su ISO oficial con la RAM automática.");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
