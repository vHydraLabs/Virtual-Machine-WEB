const {chromium} = require("playwright");
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN,args:["--enable-unsafe-swiftshader"]});
  const page = await browser.newPage();
  try {
    page.on("console", msg => console.log("browser:", msg.text()));
    page.on("pageerror", err => console.error(err));
    await page.goto("http://127.0.0.1:8181/Virtual-Machine-WEB/");
    await page.waitForSelector("#start:enabled");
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
    page.on("dialog", dlg => dlg.accept());
    await page.click("#force");
    await page.waitForFunction(() => document.body.dataset.running === "false");
  } catch (error) {
    console.error(await page.evaluate(() => ({
      status:document.querySelector("#status")?.textContent, error:document.querySelector("#error")?.textContent,
      isolated:crossOriginIsolated, probe:document.body.dataset.probeTail
    })).catch(() => ({})));
    throw error;
  } finally {await browser.close();}
})().catch(err => {console.error(err);process.exitCode=1;});
