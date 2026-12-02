// iPXE runs inside the emulated PC, uses DHCP and downloads a unique URL.
const {chromium}=require("playwright");
const http=require("node:http");
(async()=>{
  const server=http.createServer();
  const token=require("node:crypto").randomUUID();
  let bootScriptFetched=false;
  const request=new Promise(resolve=>server.on("request",(req,res)=>{
    if(req.url==="/boot.ipxe") {bootScriptFetched=true;res.end("#!ipxe\nchain http://192.168.127.254:8182/"+token+"?ip=\u0024{net0/ip}\n");return;}
    if(req.url.startsWith("/"+token+"?ip=192.168.127.")) {res.end("#!ipxe\nexit\n");resolve(req.url);return;}
    res.writeHead(404).end();
  }));
  await new Promise((resolve,reject)=>server.once("error",reject).listen(8182,"127.0.0.1",resolve));
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:["--enable-unsafe-swiftshader"]});
  let timer;
  try {
    const page=await browser.newPage();
    page.on("console",msg=>{if(msg.type()==="warning" || msg.type()==="error") console.log(msg.text());});
    await page.goto("http://127.0.0.1:8181/Virtual-Machine-WEB/");
    await page.waitForSelector("#start:enabled");
    await page.selectOption("#profile","linux");
    await page.click(".advanced summary");
    await page.selectOption("#network","relay");
    await page.selectOption("#adapter","rtl8139");
    await page.locator("#iso").setInputFiles(process.env.HYDRA_NETWORK_ISO);
    await page.click("#start");
    await page.waitForFunction(()=>document.querySelector("#linkState").textContent==="Ethernet connected" || document.querySelector("#error").textContent,null,{timeout:90000});
    const error=await page.locator("#error").textContent(); if(error) throw Error(error);
    const url=await Promise.race([request,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(bootScriptFetched ? "iPXE fetched its boot script but did not fetch its DHCP-specific URL" : "Ethernet connected but iPXE did not fetch its boot script")),90000);})]);
    console.log("Guest DHCP and HTTP through WebSocket Ethernet:",url.split("?")[1]);
  } finally {clearTimeout(timer);await browser.close();server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
