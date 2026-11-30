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
      const {execFileSync}=require("node:child_process");
      const fs=require("node:fs");
      for(let iteration=0;iteration<12;iteration++){
        await new Promise(resolve=>setTimeout(resolve,20000));
        const canvas=page.locator("#screen");
        const shot=await canvas.screenshot({timeout:12000,animations:"allow"});
        fs.writeFileSync("raye-screen.png",shot);
        const transcript=execFileSync("tesseract",["stdin","stdout","--psm","6"],{input:shot,encoding:"utf8",stdio:["pipe","pipe","ignore"]});
        const tail=(await page.locator("#bootLines").textContent()).slice(-650);
        console.log("Visible Raye screen",JSON.stringify(transcript.slice(-850)),"Guest serial tail",tail);
        if(/(?:install raye|try raye linux|activities|applications menu)/i.test(transcript)) {
          console.log("Raye desktop text visible");break;
        }
      }
    } finally {
      console.log("Display:",await page.locator("#fps").textContent());
      console.log("Guest serial:",(await page.locator("#bootLines").textContent()).slice(-2500));
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
