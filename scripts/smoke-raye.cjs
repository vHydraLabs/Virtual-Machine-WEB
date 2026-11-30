const {chromium}=require("playwright");

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:["--enable-unsafe-swiftshader"]});
  try {
    const page=await browser.newPage();
    page.on("pageerror",console.error);
    page.on("console",msg=>{if(["warning","error"].includes(msg.type())) console.log(msg.text());});
    await page.goto("http://127.0.0.1:8181/");
    await page.waitForSelector("#start:enabled");
    await page.locator("#iso").setInputFiles(process.env.HYDRA_RAYE_ISO);
    await page.click("#start");
    async function waitFor(check,timeout) {
      await page.waitForFunction(check,null,{timeout});
      const error=await page.locator("#error").textContent();
      if(error) throw Error(error);
    }
    try {
      await waitFor(()=>/Console: colour VGA/i.test(document.querySelector("#bootLines").textContent) ||
        document.querySelector("#error").textContent,120000);
      await page.waitForSelector("#bootLog[open]:visible");
      await page.waitForSelector("#screen:visible");
      console.log("Raye selected its VGA text console. The serial log and guest canvas are visible.");
      await waitFor(()=>document.body.dataset.kernelStage==="userspace" ||
        document.querySelector("#error").textContent,480000);
      const serial=await page.locator("#bootLines").textContent();
      if(!/Run \/init as init process|systemd\[1\]/.test(serial))
        throw Error("Missing guest userspace milestone in the boot log.");
      console.log("Raye reached early userspace from its official ISO.");
      const shot=await page.locator("#screen").screenshot();
      require("node:fs").writeFileSync("raye-screen.png",shot);
      console.log("Visible VGA text:",require("node:child_process").execFileSync("tesseract",
        ["stdin","stdout","--psm","6"],{input:shot,encoding:"utf8",stdio:["pipe","pipe","ignore"]}).slice(-1200));
    } finally {
      console.log("Display:",await page.locator("#fps").textContent());
      console.log("Guest serial:",(await page.locator("#bootLines").textContent()).slice(-2500));
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
