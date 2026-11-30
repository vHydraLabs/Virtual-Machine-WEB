// Check the actual Pages URL after deployment, including its isolation worker and CDN.
const { chromium } = require("playwright");
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN});
  try {
    const page = await browser.newPage();
    for (const width of [1280, 390]) {
      await page.setViewportSize({width, height:844});
      await page.goto(process.env.PUBLIC_URL);
      await page.waitForSelector("#start:enabled");
      const selector = ".wordmark > .brand-logo";
      if (await page.locator('img[src*="hydra-labs-"]').count() !== 1)
        throw Error("Expected a single profile logo in the header");
      {
        const logo = page.locator(selector);
        await logo.waitFor({state:"visible"});
        await logo.scrollIntoViewIfNeeded();
        const src = await logo.evaluate(async img => {
          await img.decode();
          const box = img.getBoundingClientRect();
          const center = document.elementFromPoint(box.x+box.width/2, box.y+box.height/2);
          if (img.alt !== "Hydra Labs" || img.parentElement.textContent.trim() || box.width !== 32 || box.height !== 32)
            throw Error("Expected a compact header logo without visible brand text");
          if (center !== img || !img.naturalWidth)
            throw Error("Logo is clipped or covered");
          return img.currentSrc;
        });
        if (new URL(src).origin !== new URL(process.env.PUBLIC_URL).origin)
          throw Error("Logo is not being served by Pages");
        // Sample the rendered element, excluding its frame, to catch a blank logo.
        const png = await logo.screenshot();
        const visible = await page.evaluate(async encoded => {
          const bitmap = new Image();
          bitmap.src = "data:image/png;base64,"+encoded;
          await bitmap.decode();
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width; canvas.height = bitmap.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(bitmap,0,0);
          const data = ctx.getImageData(6,6,canvas.width-12,canvas.height-12).data;
          let dark=0, light=0;
          for(let i=0;i<data.length;i+=4) {
            const value=(data[i]+data[i+1]+data[i+2])/3;
            if(value<120) dark++;
            if(value>135) light++;
          }
          return Math.min(dark,light)>data.length/4*0.01;
        }, png.toString("base64"));
        if(!visible) throw Error("No contrasting logo visible inside "+selector);
        console.log(width, selector, src);
      }
    }
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
