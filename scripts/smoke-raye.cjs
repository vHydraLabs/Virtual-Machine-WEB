const {chromium}=require("playwright");
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:["--enable-unsafe-swiftshader"]});
  try {
    const page=await browser.newPage();
    page.on("console",msg=>{if (msg.type()==="warning" || msg.type()==="error") console.log(msg.text());});
    page.on("pageerror",console.error);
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
