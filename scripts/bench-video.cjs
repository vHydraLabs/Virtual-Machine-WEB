// A real-mode guest writes a band of VGA memory or flips between two VBE pages.
// The PIT is set to ~240 Hz so the guest can supply more than 120 changes/s.
const fs=require("node:fs");
const {chromium}=require("playwright");
const setMode="b8024f bb1801 cd10 b800a0 8ec0 fc ";
const timer="b036 e643 b86c13 e640 88e0 e640 fb ";
const workloads={
  stripe:setMode+timer+"31c0 054108 31ff b90020 f3ab f4 ebf3",
  flip:setMode+"be2400 bace01 b80500 ef 42 89f0 ef 31ff b87777 b90080 f3ab 46 83fe48 72e5 "+
    timer+"bace01 b80900 ef 42 31c0 350003 ef f4 ebf9"
};

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,
    args:["--enable-unsafe-swiftshader","--disable-gpu-vsync","--disable-frame-rate-limit"]});
  try {
    for(const [name,program] of Object.entries(workloads)) {
      const sector=Buffer.alloc(512);
      Buffer.from(program.replace(/ /g,""),"hex").copy(sector);
      sector.writeUInt16LE(0xaa55,510);
      fs.writeFileSync("dist/rom/probe.bin",sector);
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
          return {frames:times.length,seconds:(end-start)/1000,fps:times.length*1000/(end-start),
            p95ms:gaps[Math.ceil(gaps.length*.95)-1]};
        },start);
        console.log(name,JSON.stringify(result));
        if(result.frames<3) throw Error("Missing animated guest frames");
      } finally {await page.close();}
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
