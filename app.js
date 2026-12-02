import {SharedDisplay} from "./shared-video.mjs";
import {setupDisks} from "./disk-panel.mjs";
import {setupDisplayControls} from "./display-controls.mjs";
import {notice,setupLanguage,text} from "./locale.mjs";
import {profiles,detectProfile,diskSizes} from "./profiles.mjs";
import {guestRam} from "./memory.mjs";

const el = id => document.getElementById(id);
let currentStatus=["Powered off","Apagada"], currentError=[];
function status(en,es) {currentStatus=[en,es]; el("status").textContent=text(en,es);}
function refreshLanguage() {
  renderLink();
  status(...currentStatus);
  el("error").textContent=text(...currentError)||"";
  if(el("screen").hidden) el("engineInfo").textContent=text("Running locally","Ejecución local");
  el("isoName").textContent=el("iso").files[0]?.name || text("No ISO selected","Ninguna seleccionada");
  update();
}
let ready = false, worker, running = false, video, frames = 0;
const frameGaps=new Float32Array(256);
let lastDraw=0,gapCount=0;
let linkState="";
function renderLink() {
  const labels={up:["Ethernet connected","Ethernet conectada"],down:["Gateway disconnected","Pasarela desconectada"],pending:["Connecting to gateway…","Conectando a la pasarela…"]};
  el("linkState").textContent=labels[linkState]?text(...labels[linkState]):"";
}
let displayState="waiting", lastHeartbeat=0, lastSerial=-Infinity;
const settings = ["profile", "ram", "cores", "disk", "choose", "clear", "bootMode", "target", "network", "adapter", "relay", "cache"];
const keysDown = new Set(), buttonsDown = new Set();
function update() {
  const test = el("profile").value === "test";
  for (const id of settings) el(id).disabled = !!worker || (id === "disk" && test);
  el("relaySettings").hidden=el("network").value!=="relay";
  el("adapter").disabled=!!worker || el("network").value==="off";
  const profile=el("profile").value;
  el("ramNote").textContent=text(`Enter 128–2047 MiB. Auto uses ${profiles[profile].ram} MiB`+(profile==="linux"?" or 2047 MiB for direct Raye boot.":"."),"RAM de 128 a 2047 MiB. Auto usa "+profiles[profile].ram+" MiB"+(profile==="linux"?" o 2047 MiB para el arranque directo de Raye.":"."));
  el("win11Note").hidden=profile!=="win11";
  el("bootChoice").hidden = el("profile").value !== "linux";
  el("start").disabled = !ready || !!worker;
  el("force").disabled = !worker;
  el("cad").disabled = el("power").disabled = !running;
  el("guestLabel").textContent = el("profile").selectedOptions[0].textContent;
  el("diskNote").textContent = test ? text("The boot test uses a diagnostic floppy disk.","La prueba usa un disquete de diagnóstico.") :
    text("The disk stays in this browser. Manage it in Virtual disks.","El disco se guarda en este navegador. Administralo en Discos virtuales.");
  document.body.dataset.running = String(running);
}
function drawFrame(frame) {
  video.draw(frame); frames++;
  const now=performance.now();
  if(lastDraw && gapCount<frameGaps.length) frameGaps[gapCount++]=now-lastDraw;
  lastDraw=now;
  const info=frame.width+" × "+frame.height+" · "+video.name;
  if(el("engineInfo").textContent!==info) el("engineInfo").textContent=info;
  if(el("screen").hidden){el("empty").hidden=true; el("screen").hidden=false;}
}
const sharedDisplay=new SharedDisplay(drawFrame,error=>stop(error.message,error.es));
function stop(message,es) {
  sharedDisplay.stop();
  linkState="";renderLink();
  currentError=[message,es];
  worker?.terminate(); worker = undefined; running = false;
  video?.reset(); frames=0;lastDraw=gapCount=0;
  keysDown.clear(); buttonsDown.clear();
  el("screen").hidden = true; el("empty").hidden = false; el("fps").textContent = "";
  el("engineInfo").textContent = text("Running locally","Ejecución local");
  el("error").textContent = text(message,es) || ""; status("Powered off","Apagada"); update();
}
async function prepare() {
  if (!isSecureContext) throw notice("Open the console over HTTPS or on localhost.","Abrí la consola por HTTPS o en localhost.");
  if (!crossOriginIsolated) {
    if (!navigator.serviceWorker) throw notice("This browser needs service worker support.","Este navegador necesita soporte de service workers.");
    await navigator.serviceWorker.register(new URL("./isolation-sw.js", import.meta.url));
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((resolve,reject) => {
      const timer = setTimeout(() => reject(notice("Reload the page to enable shared memory.","Recargá la página para activar la memoria compartida.")), 10000);
      navigator.serviceWorker.addEventListener("controllerchange", () => {clearTimeout(timer); resolve();}, {once:true});
    });
    const key = "hydra-reload-" + location.pathname;
    if (!sessionStorage.getItem(key)) {sessionStorage.setItem(key,"1"); location.reload(); return;}
    sessionStorage.removeItem(key);
    throw notice("The browser blocked shared memory. Open the link directly in a tab.","El navegador bloqueó la memoria compartida. Abrí el enlace directamente en una pestaña.");
  }
  sessionStorage.removeItem("hydra-reload-" + location.pathname);
  if (typeof SharedArrayBuffer === "undefined" || !window.Worker) throw notice("This browser does not support WebAssembly threads.","Este navegador no admite los hilos de WebAssembly.");
  ready = true; update();
}
el("start").onclick = async () => {
  if (!ready || worker) return;
  try {
    linkState=el("network").value==="relay"?"pending":"";renderLink();
    displayState="waiting";lastHeartbeat=performance.now();lastSerial=-Infinity;
    currentError=[]; el("error").textContent="";
    const ram = el("ram");
    if (ram.validity.badInput) throw notice("Enter memory as a whole number of MiB.","Escribí la memoria en MiB enteros.");
    const requestedRam = ram.value === "" ? null : guestRam(ram.valueAsNumber,512);
    const {createVideo} = await import("./video.mjs");
    video ??= createVideo(el("screen"));
    if (worker) return;
    document.body.dataset.booted = "false"; document.body.dataset.probeTail = ""; document.body.dataset.kernelStage = "";
    el("bootLog").hidden=true; el("bootLog").open=false; el("bootLines").textContent="";
    const vm = worker = new Worker(new URL("./vm.mjs",import.meta.url),{type:"module"});
    vm.onerror = e => {if (worker === vm) stop(e.message || "The QEMU worker failed.",e.message || "Falló el worker de QEMU.");};
    vm.onmessage = ({data}) => {
      if (vm !== worker) return;
      switch (data.type) {
        case "error": stop(data.message,data.es); return;
        case "network":linkState=data.state;renderLink();return;
        case "controlError":
          currentError=[data.message,data.es];el("error").textContent=text(...currentError);return;
        case "off": stop(); return;
        case "phase": status(data.message,data.es); return;
        case "running":
          running = true; status("Running · "+data.ram+" MiB","Encendida · "+data.ram+" MiB"); update();
          if(data.direct) {
            el("bootLog").hidden=false; el("bootLog").open=true;
            status("Waiting for the Raye kernel","Esperando al kernel de Raye");
          }
          if (data.gib) el("disk").value = String(data.gib);
          el("viewport").focus(); return;
        case "bootLog": {
          lastSerial=performance.now();
          const log=el("bootLines");
          const follow=log.scrollHeight-log.clientHeight-log.scrollTop<8;
          const clean=data.chunk.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,"").replace(/[\x00-\x08\x0b-\x1f\x7f]/g,"");
          log.textContent=(log.textContent+clean).slice(-32768);
          if(follow) log.scrollTop=log.scrollHeight;
          return;
        }
        case "kernel":
          document.body.dataset.kernelStage = data.stage;
          status(data.stage==="linux"?"Raye kernel started":"Raye reached early userspace",data.stage==="linux"?"Kernel de Raye iniciado":"Raye está iniciando el sistema live");
          return;
        case "booted": document.body.dataset.booted = "true"; return;
        case "probe": document.body.dataset.probeTail = data.tail; return;
        case "displayStatus":
          displayState=data.state;lastHeartbeat=performance.now();return;
        case "sharedDisplay":
          try {sharedDisplay.set(data);} catch(error){stop(error.message,error.es);}
          return;
        case "endSharedDisplay": sharedDisplay.stop(); return;
        case "frame":
          lastHeartbeat=performance.now();
          try {
            drawFrame(data);
            vm.postMessage({type:"painted",buffer:data.buffer},[data.buffer]);
          } catch (error) {stop(error.message,error.es);}
      }
    };
    status("Preparing…","Preparando…"); update();
    vm.postMessage({type:"start", profile:el("profile").value, ram:requestedRam, bootMode:el("bootMode").value,
      network:el("network").value, relay:el("relay").value.trim(), adapter:el("adapter").value,
      cache:Number(el("cache").value), target:Number(el("target").value), cores:+el("cores").value, gib:+el("disk").value, iso:el("iso").files[0]});
  } catch (error) {stop(error.message,error.es);}
};
let lastSample = performance.now();
setInterval(() => {
  const now = performance.now();
  if (running) {
    let value;
    if (frames) value=Math.round(frames*1000/(now-lastSample))+" FPS";
    else if (now-lastHeartbeat>4000) value=text("Waiting for QEMU","Esperando a QEMU");
    else if (displayState==="compatibility") value=text("Compatibility display","Video de compatibilidad");
    else if (displayState==="unsupported") value=text("Unsupported video mode","Modo de video no compatible");
    else if (displayState==="waiting") value=text("Waiting for guest display","Esperando la pantalla del invitado");
    else if(now-lastSerial<4000) value=text("Boot log active","Registro de arranque activo");
    else value=text("No screen changes","Sin cambios en la pantalla");
    if(frames && gapCount){
      const gaps=frameGaps.slice(0,gapCount).sort();
      const p95=gaps[Math.ceil(gaps.length*.95)-1].toFixed(1);
      el("fps").title=text("Distinct guest frames drawn · p95 interval ","Cuadros distintos dibujados · intervalo p95 ")+p95+" ms";
    } else {
      el("fps").title=text("Distinct guest frames drawn per second","Cuadros distintos dibujados por segundo");
    }
    el("fps").textContent=value;
  }
  lastSample=now;frames=gapCount=0;
},1000);
document.addEventListener("visibilitychange",()=>{
  worker?.postMessage({type:"visible",value:!document.hidden});
  if(!document.hidden) sharedDisplay.resume();
});
el("power").onclick = () => {worker?.postMessage({type:"power"}); status("Requesting shutdown…","Solicitando apagado…");};
el("force").onclick = () => {
  if (worker && (!running || confirm(text("Force power off? The guest may lose unsaved changes.","¿Forzar el apagado? El sistema invitado puede perder cambios pendientes.")))) {
    if (running) worker.postMessage({type:"force"}); else stop();
  }
};
function applyProfile() {
  const defaults=profiles[el("profile").value];
  el("cores").value=String(defaults.cores);
  el("disk").value=String(defaults.disk);
}
el("network").onchange=update;
el("profile").onchange = () => {
  applyProfile();
  if (el("profile").value === "test") el("clear").click();
  update();
};
el("choose").onclick = () => el("iso").click();
el("iso").onchange = () => {
  const file = el("iso").files[0];
  if (file && el("profile").value === "test") {
    el("profile").value=detectProfile(file.name);
    applyProfile();
  }
  el("isoName").textContent = file?.name || text("No ISO selected","Ninguna seleccionada"); el("clear").hidden = !file; update();
};
el("clear").onclick = () => {el("iso").value = ""; el("iso").onchange();};
for (const [id,tab] of [["tabConsole","console"],["tabSettings","settings"]]) el(id).onclick = () => {
  document.body.dataset.tab = tab;
  for (const btn of ["tabConsole","tabSettings"]) el(btn).setAttribute("aria-current",btn === id ? "page" : "false");
};
setupDisplayControls();
setupDisks(data=>new Promise((resolve,reject)=>{
  const manager=new Worker(new URL("./disk-worker.mjs",import.meta.url),{type:"module"});
  manager.onmessage=({data:reply})=>{
    manager.terminate();
    if(reply.error)reject(notice(reply.error,reply.es));else resolve(reply.rows);
  };
  manager.onerror=event=>{manager.terminate();reject(Error(event.message));};
  manager.postMessage(data);
}),diskSizes);
function send(events) {
  if (running && events.length) worker.postMessage({type:"input",events});
}
const special={Escape:"esc",Backspace:"backspace",Tab:"tab",Enter:"ret",Space:"spc",ControlLeft:"ctrl",ControlRight:"ctrl_r",ShiftLeft:"shift",ShiftRight:"shift_r",AltLeft:"alt",AltRight:"alt_r",MetaLeft:"meta_l",MetaRight:"meta_r",CapsLock:"caps_lock",ArrowLeft:"left",ArrowRight:"right",ArrowUp:"up",ArrowDown:"down",PageUp:"pgup",PageDown:"pgdn",Home:"home",End:"end",Insert:"insert",Delete:"delete",Minus:"minus",Equal:"equal",BracketLeft:"bracket_left",BracketRight:"bracket_right",Backslash:"backslash",Semicolon:"semicolon",Quote:"apostrophe",Backquote:"grave_accent",Comma:"comma",Period:"dot",Slash:"slash",IntlBackslash:"less",NumLock:"num_lock",NumpadEnter:"kp_enter",NumpadDecimal:"kp_decimal",NumpadAdd:"kp_add",NumpadSubtract:"kp_subtract",NumpadMultiply:"kp_multiply",NumpadDivide:"kp_divide"};
function qcode(code) {
  if(/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if(/^Digit[0-9]$/.test(code)) return code.slice(5);
  if(/^Numpad[0-9]$/.test(code)) return "kp_"+code.slice(6);
  if(/^F([1-9]|1[0-2])$/.test(code)) return code.toLowerCase();
  return special[code];
}
const keyEvent=(code,down)=>({type:"key",data:{down,key:{type:"qcode",data:code}}});
const btnEvent=(button,down)=>({type:"btn",data:{down,button}});
el("cad").onclick=()=>send([keyEvent("ctrl",true),keyEvent("alt",true),keyEvent("delete",true),keyEvent("delete",false),keyEvent("alt",false),keyEvent("ctrl",false)]);
const viewport=el("viewport");
for(const type of ["keydown","keyup"]) viewport.addEventListener(type,e=>{
  const code=qcode(e.code); if(e.target !== viewport || !code || !running) return;
  e.preventDefault(); if(e.repeat) return;
  const down=type==="keydown";
  if(down) keysDown.add(code); else keysDown.delete(code);
  send([keyEvent(code,down)]);
});
function release(){
  send([...Array.from(keysDown,c=>keyEvent(c,false)),...Array.from(buttonsDown,b=>btnEvent(b,false))]);
  keysDown.clear();buttonsDown.clear();
}
viewport.addEventListener("blur",release);
window.addEventListener("blur",release);
const screenEl=el("screen");
function position(e) {
  const output = screenEl;
  const r=screenEl.getBoundingClientRect();
  const width=Number(output.dataset.guestWidth) || output.width;
  const height=Number(output.dataset.guestHeight) || output.height;
  if(!width || !height) return [];
  const scale=Math.min(r.width/width,r.height/height);
  function axis(name,cursor,origin,box,actual) {
    const coord=(cursor-origin-(box-actual)/2)/actual;
    return {type:"abs",data:{axis:name,value:Math.round(Math.max(0,Math.min(1,coord))*32767)}};
  }
  return [axis("x",e.clientX,r.left,r.width,width*scale),axis("y",e.clientY,r.top,r.height,height*scale)];
}
let moveFrame = 0;
screenEl.onpointermove = e => {
  cancelAnimationFrame(moveFrame);
  moveFrame = requestAnimationFrame(() => {
    send(position(e));
  });
};
for(const type of ["pointerdown","pointerup"]) screenEl.addEventListener(type,e=>{
  const b=["left","middle","right"][e.button]; if(!b) return;
  cancelAnimationFrame(moveFrame);
  e.preventDefault();viewport.focus();
  const down=type==="pointerdown";
  if(down){screenEl.setPointerCapture(e.pointerId);buttonsDown.add(b);}else buttonsDown.delete(b);
  send([...position(e),btnEvent(b,down)]);
});
screenEl.onpointercancel=release;
screenEl.oncontextmenu=e=>e.preventDefault();
screenEl.addEventListener("wheel",e=>{
  if(!e.deltaY) return;
  e.preventDefault(); const b=e.deltaY>0?"wheel-down":"wheel-up";send([btnEvent(b,true),btnEvent(b,false)]);
},{passive:false});

setupLanguage(refreshLanguage);
prepare().catch(error => stop(error.message,error.es));
