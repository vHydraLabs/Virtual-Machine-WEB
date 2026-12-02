const {chromium} = require("playwright");
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN,args:["--enable-unsafe-swiftshader"]});
  const page = await browser.newPage();
  try {
    page.on("console", msg => console.log("browser:", msg.text()));
    page.on("pageerror", err => console.error(err));
    await page.goto("http://127.0.0.1:8181/Virtual-Machine-WEB/");
    await page.waitForSelector("#start:enabled");
    async function checkLogo() {
      const logo=page.locator(".wordmark .brand-logo");
      await logo.waitFor({state:"visible"});
      const visible=await logo.evaluate(async img=>{
        await img.decode();
        const box=img.getBoundingClientRect();
        return img.naturalWidth>0 && new URL(img.currentSrc).origin===location.origin &&
          box.width===32 && box.height===32 && box.left>=0 && box.right<=innerWidth;
      });
      if(!visible) throw Error("The Hydra Labs profile logo is missing from the header");
    }
    await checkLogo();
    if (await page.locator("html").getAttribute("lang")!=="en" || (await page.locator("#start").innerText())!=="Start machine")
      throw Error("English is not the default language.");
    await page.locator("#language").selectOption("es");
    await page.reload();
    await page.waitForSelector("#start:enabled");
    if ((await page.locator("#start").innerText())!=="Encender máquina") throw Error("Spanish preference was lost.");
    await page.locator('a[href="./creditos.html"]').click();
    await page.waitForFunction(()=>document.documentElement.lang==="es");
    await page.locator("#language").selectOption("en");
    await page.locator('a[href="./"]').click();
    await page.waitForSelector("#start:enabled");
    async function checkTheme(selector, bordered=true) {
      const style=await page.locator(selector).evaluate(el=>{
        const s=getComputedStyle(el);
        return [s.backgroundColor,s.color,s.borderTopColor,s.borderTopWidth];
      });
      if(style[0]!=="rgb(0, 0, 0)" || style[1]!=="rgb(255, 255, 255)" ||
         (bordered && (style[2]!=="rgb(255, 255, 255)" || parseFloat(style[3])===0)))
        throw Error("Unexpected monochrome theme on "+selector+": "+style.join(", "));
    }
    if(await page.locator("html").evaluate(el=>getComputedStyle(el).colorScheme)!=="dark") throw Error("Expected dark web controls");
    await checkTheme("body",false);
    for(const selector of [".settings",".tools","#start","#profile","#language"]) await checkTheme(selector);
    await page.click("#manageDisks");
    await checkTheme("#disksDialog");
    await page.click("#closeDisks");
    await page.setViewportSize({width:390,height:844});
    await checkLogo();
    await checkTheme(".tabbar");
    await page.click("#tabSettings");
    await page.waitForSelector(".settings:visible");
    await page.click("#tabConsole");
    await page.setViewportSize({width:1280,height:720});
    await page.click("#full");
    await page.waitForSelector("#exitFull:visible");
    await checkTheme("#exitFull");
    await page.click("#hudFull");
    if(await page.locator("#exitFull").isVisible() || await page.locator("#fps").isVisible()) throw Error("Overlay remains visible");
    await page.keyboard.press("Alt+Shift+h");
    await page.waitForSelector("#exitFull:visible"); await page.click("#exitFull");
    await page.locator("#ram").fill("2048");
    await page.click("#start");
    await page.waitForFunction(()=>document.querySelector("#error").textContent.includes("2047 MiB"));
    if (!(await page.locator("#error").textContent()).startsWith("Enter ")) throw Error("Expected an English memory error.");
    await page.locator("#ram").fill("1793");
    await page.click("#start");
    await page.waitForFunction(() => document.body.dataset.booted === "true" || document.querySelector("#error").textContent, null,{timeout:150000});
    const error = await page.locator("#error").textContent();
    if (error) throw Error(error);
    console.log("BIOS arrancada");
    await page.waitForSelector("#screen:visible");
    await page.locator("#viewport").focus();
    await page.keyboard.press("x");
    await page.waitForFunction(() => document.body.dataset.probeTail?.endsWith("x"));
    const visible = await page.locator("#screen").evaluate(canvas => {
      const snapshot = document.createElement("canvas");
      snapshot.width = canvas.width; snapshot.height = canvas.height;
      const ctx = snapshot.getContext("2d");
      ctx.drawImage(canvas,0,0);
      return ctx.getImageData(0,0,canvas.width,canvas.height).data.some((v,i) => i%4!==3 && v>100);
    });
    if (!visible) throw Error("La pantalla del invitado está vacía.");
    await page.keyboard.press("v");
    await page.waitForFunction(()=>{
      const canvas=document.querySelector("#screen");
      if(canvas.width!==640 || canvas.height!==480)return false;
      const ctx=document.createElement("canvas").getContext("2d");
      ctx.drawImage(canvas,0,0);
      return ctx.getImageData(0,0,1,1).data[0]>220;
    });
    console.log("BIOS VGA mode 12h rendered a guest-written pixel.");
    let allowDialog=true;
    page.on("dialog", dlg => allowDialog?dlg.accept():dlg.dismiss());
    await page.click("#force");
    await page.waitForFunction(() => document.body.dataset.running === "false");
    if (process.env.HYDRA_TEST_ISO) {
      await page.locator("#profile").selectOption("win11");
      if (!await page.locator("#win11Note").isVisible() || await page.locator("#disk").inputValue()!=="64") throw Error("Windows 11 profile is incomplete.");
      await page.locator("#profile").selectOption("linux");
      await page.locator("#iso").setInputFiles(process.env.HYDRA_TEST_ISO);
      await page.locator("#disk").selectOption("2");
      await page.locator("#ram").fill("2047");
      for (const medium of ["ISO local","disco persistente"]) {
        await page.click("#start");
        await page.waitForFunction(() => {
          const canvas=document.querySelector("#screen");
          if(canvas.hidden) return false;
          const ctx=document.createElement("canvas").getContext("2d");
          ctx.drawImage(canvas,0,0);
          const [r,g,b]=ctx.getImageData(0,0,1,1).data;
          return r<20 && g>120 && b<20;
        },null,{timeout:35000});
        await page.locator("#viewport").focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => {
          const screen=document.querySelector("#screen");
          if(screen.width!==640 || screen.height!==480) return false;
          const ctx=document.createElement("canvas").getContext("2d");
          ctx.drawImage(screen,0,0);
          const [r,g,b]=ctx.getImageData(0,0,1,1).data;
          return r<10 && g>90 && g<120 && b>245;
        },null,{timeout:15000});
        console.log("Indexed VGA and driver-programmed planar VGA rendered guest palette colors.");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => {
          const screen=document.querySelector("#screen");
          return (!screen.hidden && screen.width===1024 && screen.height===768) || document.querySelector("#error").textContent;
        },null,{timeout:120000});
        const fault=await page.locator("#error").textContent();
        if (fault) throw Error(fault);
        await page.waitForFunction(() => {
          const ctx=document.createElement("canvas").getContext("2d");
          ctx.drawImage(document.querySelector("#screen"),0,0);
          const pixel=ctx.getImageData(0,0,1,1).data;
          return Math.min(pixel[0],pixel[1],pixel[2])>230;
        });
        if (medium==="ISO local") {
          await page.click("#manageDisks");
          await page.waitForSelector("#diskDetails:visible");
          if(await page.locator("#deleteDisk").isEnabled())throw Error("Running disk exposed destructive controls");
          await page.click("#closeDisks");
          const readings=[];
          for(let i=0;i<4;i++) {
            await page.waitForTimeout(1000);
            readings.push(await page.locator("#fps").textContent());
          }
          console.log("1024x768 animated guest, observed display samples:", readings);
          if (!readings.some(v=>parseInt(v,10)>1)) throw Error("No successive animated guest frames");
        }
        console.log("Arranque gráfico 1024 × 768 desde "+medium);
        await page.click("#force");
        await page.waitForFunction(() => document.body.dataset.running === "false");
        await page.click("#manageDisks");
        await page.waitForSelector("#diskDetails:visible");
        if(medium==="ISO local") {
          await page.fill("#diskName","QA disk");
          await page.click("#renameDisk");
          await page.waitForFunction(()=>document.querySelector("#diskList").selectedOptions[0]?.textContent==="QA disk");
          await page.selectOption("#diskSizes","8");
          await page.click("#growDisk");
          await page.waitForFunction(()=>document.querySelector("#diskInfo").textContent.includes("8 GiB"));
          await page.click("#closeDisks");
          await page.click("#clear");
        } else {
          allowDialog=false;await page.click("#deleteDisk");
          if(!await page.locator("#diskDetails").isVisible())throw Error("Cancelled deletion removed the disk");
          allowDialog=true;await page.click("#deleteDisk");await page.waitForSelector("#diskEmpty:visible");
          await page.click("#closeDisks");
        }
      }
    }
  } catch (error) {
    console.error(await page.evaluate(() => ({
      status:document.querySelector("#status")?.textContent, error:document.querySelector("#error")?.textContent,
      video:document.querySelector("#engineInfo")?.textContent, fps:document.querySelector("#fps")?.textContent,
      pixel:(()=>{const ctx=document.createElement("canvas").getContext("2d");ctx.drawImage(document.querySelector("#screen"),0,0);return [...ctx.getImageData(0,0,1,1).data];})(),
      isolated:crossOriginIsolated, probe:document.body.dataset.probeTail
    })).catch(() => ({})));
    throw error;
  } finally {await browser.close();}
})().catch(err => {console.error(err);process.exitCode=1;});
