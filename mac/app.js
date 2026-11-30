import {setupDisks} from "./disk-panel.mjs";
import {setupDisplayControls} from "./display-controls.mjs";
import {setupLanguage,text} from "./locale.mjs";
const el = id => document.getElementById(id);
const token = document.querySelector('meta[name=session]').content;
const profiles = {linux:[1024,2,16], raye:[3072,2,32], "windows-xp":[512,1,8], windows:[2048,2,32],win7:[2048,2,32],win8:[3072,2,32],win10:[4096,2,64],win11:[8192,4,80]};
let state = {running:false, disks:{}}, limits = {ram:4096,cores:4};
let busy = false, currentProfile = "", inputQueue = [], inputActive = false;
const keysDown = new Set(), buttonsDown = new Set();

async function api(path, payload, image=false) {
  const options = {headers:{"X-VM-Session":token},cache:"no-store"};
  if (payload !== undefined) {
    options.method = "POST";
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(payload);
  }
  const response = await fetch("/api/"+path, options);
  if (!response.ok) {
    const detail = await response.text();
    let message = detail;
    try { message = JSON.parse(detail).error; } catch {}
    throw new Error(message || text("Could not connect to the VM.","Falló la conexión con la máquina."));
  }
  return image ? response.blob() : response.json();
}

function render() {
  const p = el("profile").value;
  el("nativeMemory").textContent=text(`This Mac has ${limits.ram} MiB of RAM. Leave memory for macOS and your other apps.`,`Esta Mac tiene ${limits.ram} MiB de RAM. Dejá memoria para macOS y tus otras apps.`);
  el("useDisk").disabled = busy || state.running;
  el("resolutionRow").hidden = p !== "raye";
  el("resolution").disabled = busy || state.running;
  const diskProfile = p === "raye" ? "linux" : p;
  const exists = Object.hasOwn(state.disks,diskProfile);
  if (exists) el("disk").value = state.disks[diskProfile];
  el("diskHelp").textContent = exists ? text("Existing disk. Your files stay on this Mac.","Disco existente. Se conserva entre sesiones.") : text("The disk stays on this Mac after shutdown.","Se conserva al apagar la máquina.");
  if (p === "raye" && exists) el("diskHelp").textContent = text("Uses the existing Linux virtual disk.","Usa el disco virtual Linux existente.");
  for (const id of ["profile","ram","cores","choose","clear","start","disk","target","network","adapter"])
    el(id).disabled = busy || state.running || (id==="disk" && exists);
  for (const id of ["power","force","cad"]) el(id).disabled = busy || !state.running;
  el("adapter").disabled = busy || state.running || el("network").value==="off";
  const hasLibrary = Array.isArray(state.library);
  el("libraryPicker").hidden = !hasLibrary;
  el("choose").hidden = hasLibrary;
  el("libraryIso").disabled = busy || state.running || !state.library?.length;
  el("clear").hidden = !state.iso;
  el("isoName").textContent = state.iso || text("Virtual disk","Disco virtual");
  el("status").textContent = state.running ? text("Running","Encendida") : text("Powered off","Apagada");
  el("status").classList.toggle("on",state.running);
  el("guestLabel").textContent = el("profile").selectedOptions[0].textContent;
  const engines = {hvf:text("Apple virtualization (HVF)","Virtualización de Apple (HVF)"), kvm:text("KVM virtualization","Virtualización KVM"), tcg:text("Software emulation","Emulación por software")};
  const renderer = el("gpu").hidden ? "Canvas 2D" : "WebGL2";
  const source = state.video ? "VBE" : (state.incremental ? "VNC" : text("Snapshot","Captura"));
  el("engineInfo").textContent = state.running ? [engines[state.acceleration] || "QEMU", source, renderer].join(" · ") : text("QEMU \u00b7 Standby","QEMU · En espera");
  el("fps").hidden = !state.running;
  el("empty").hidden = state.running;
  el("screen").hidden = !state.running;
}
function defaults() {
  const [ram,cores,disk] = profiles[el("profile").value];
  el("ram").value = Math.min(limits.ram,ram);
  el("cores").value = Math.min(limits.cores,cores);
  el("disk").value = disk;
  render();
}
function sync(next) {
  const selectedRaye = !next.running && (!currentProfile || next.iso !== state.iso) &&
    /^raye(?:[-_ .]|$).*\.iso$/i.test(next.iso || "");
  if ("library" in next && Array.isArray(next.library) &&
      JSON.stringify(next.library) !== JSON.stringify(state.library)) {
    const picker = el("libraryIso");
    picker.replaceChildren(new Option(next.library.length ? text("Choose an ISO","Elegí una ISO") : text("Empty library","Biblioteca vacía"), ""),
      ...next.library.map(name => new Option(name, name)));
  }
  state = {...next, library: "library" in next ? next.library : state.library};
  if (Array.isArray(state.library)) el("libraryIso").value = state.iso || "";
  if (next.limits) limits = next.limits;
  el("ram").max = limits.ram; el("cores").max = limits.cores;
  if (state.running && state.config) {
    el("profile").value = state.config.preset === "raye" ? "raye" : state.config.profile;
    el("resolution").value = state.config.resolution || "1280x800";
    for(const id of ["network","adapter","target"]) if(state.config[id]!=null) el(id).value=state.config[id];
    for (const id of ["cores","ram","disk"]) el(id).value=state.config[id];
  } else if (selectedRaye && el("profile").value !== "raye") {
    const previous = profiles[el("profile").value];
    const ram = el("ram").valueAsNumber, cores = el("cores").valueAsNumber;
    el("profile").value = "raye";
    defaults();
    if (ram !== Math.min(limits.ram,previous[0]) && Number.isFinite(ram)) el("ram").value = ram;
    if (cores !== Math.min(limits.cores,previous[1]) && Number.isFinite(cores)) el("cores").value = cores;
  } else if (!currentProfile) {
    if (next.preferredProfile && Object.hasOwn(profiles,next.preferredProfile))
      el("profile").value = next.preferredProfile;
    defaults();
  }
  currentProfile=el("profile").value;
  render();
  updateDisplay();
}
async function act(fn) {
  if (busy) return;
  busy=true; el("error").textContent=""; render();
  try { await fn(); } catch (err) { el("error").textContent=err.message; }
  finally { busy=false; render(); }
}
el("network").onchange=render;
el("profile").onchange=defaults;
el("choose").onclick=()=>act(async()=>sync(await api("iso",{})));
el("libraryIso").onchange=()=>act(async()=>{
  const name=el("libraryIso").value;
  try { sync(await api("iso",name ? {name} : {clear:true})); }
  finally { el("libraryIso").value=state.iso || ""; }
});
el("clear").onclick=()=>act(async()=>sync(await api("iso",{clear:true})));
el("start").onclick=()=>act(async()=>{
  const preset = el("profile").value;
  const cfg = preset === "raye" ? {profile:"linux", preset:"raye", resolution:el("resolution").value} : {profile:preset};
  for(const id of ["cores","ram","disk"]) {
    if(!el(id).reportValidity()) return;
    cfg[id]=el(id).valueAsNumber;
  }
  cfg.network=el("network").value; cfg.adapter=el("adapter").value; cfg.target=Number(el("target").value);
  sync(await api("start",cfg));
  selectTab("console");
  el("viewport").focus();
  if (matchMedia("(max-width:770px)").matches) el("viewport").scrollIntoView({block:"center"});
});
el("power").onclick=()=>act(async()=>sync(await api("power",{})));
el("force").onclick=()=>act(async()=>{
  if(confirm(text("Force power off? You may lose unsaved changes.","¿Cortar la energía de la VM? Podés perder cambios sin guardar."))) sync(await api("power",{force:true}));
});
el("useDisk").onclick=()=>act(async()=>{
  const profile=el("diskList").value;
  if(state.running || !Object.hasOwn(state.disks,profile))return;
  if(state.iso)sync(await api("iso",{clear:true}));
  el("profile").value=profile;
  defaults();
  el("disksDialog").close();
  selectTab("console");
  el("start").focus();
});
setupDisplayControls();
setupDisks(async data=>{
  const rows=await api("disks",data.action==="list"?undefined:data);
  if(data.action!=="list")sync(await api("state"));
  return rows;
});
function selectTab(tab) {
  document.body.dataset.tab = tab;
  for (const [id, name] of [["tabConsole", "console"], ["tabSettings", "settings"]]) {
    if (tab === name) el(id).setAttribute("aria-current", "page");
    else el(id).removeAttribute("aria-current");
  }
  if (matchMedia("(max-width:770px)").matches) window.scrollTo(0, 0);
  updateDisplay();
}
el("tabConsole").onclick = () => selectTab("console");
el("tabSettings").onclick = () => selectTab("settings");

const surface = el("screen");
const context = surface.getContext("2d", {alpha:false});
let displayTask = null;
let transport = "";
let newFrames = 0, mark = performance.now(), paintPending = false;
const intervals = new Float32Array(180);
let intervalCount = 0, intervalIndex = 0, previousPaint = 0;
function countPaint(now) {
  if (previousPaint) {
    intervals[intervalIndex] = now - previousPaint;
    intervalIndex = (intervalIndex + 1) % intervals.length;
    intervalCount = Math.min(intervalCount + 1, intervals.length);
  }
  previousPaint = now;
  newFrames++;
}
function notePaint() {
  if (paintPending) return;
  paintPending = true;
  requestAnimationFrame(now => { paintPending = false; countPaint(now); });
}
setInterval(() => {
  const now = performance.now();
  el("fps").textContent = transport === "snapshot" ? text("Snapshots","Capturas") : Math.round(newFrames * 1000 / (now - mark)) + " FPS";
  if (newFrames && intervalCount) {
    const sorted = intervals.slice(0,intervalCount).sort();
    const p95 = sorted[Math.ceil(sorted.length * .95) - 1];
    el("fps").title = "Intervalo p95 entre dibujos: " + p95.toFixed(1) + " ms";
    if (transport !== "snapshot") el("fps").textContent += " · p95 " + p95.toFixed(0) + " ms";
  } else {
    previousPaint = 0; intervalCount = 0; intervalIndex = 0;
    el("fps").title = "Cuadros nuevos dibujados por segundo";
  }
  newFrames = 0;
  mark = now;
}, 1000);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function drawStream(response, signal, gpu = null) {
  const reader = response.body.getReader();
  let remaining = new Uint8Array(0);
  const headerBuffer = new Uint8Array(12);
  let packetBuffer = new Uint8Array(0);
  async function bytes(size) {
    if (remaining.length >= size) {
      const result = remaining.subarray(0, size);
      remaining = remaining.subarray(size);
      return result;
    }
    if (size > 34 * 1024 ** 2) throw Error("Cuadro de video demasiado grande.");
    if (size !== 12 && packetBuffer.length < size) packetBuffer = new Uint8Array(size);
    const result = size === 12 ? headerBuffer : packetBuffer.subarray(0, size);
    let offset = 0;
    while (offset < size) {
      if (!remaining.length) {
        const next = await reader.read();
        if (next.done) throw new Error("QEMU cerró la pantalla.");
        remaining = next.value;
      }
      const used = Math.min(remaining.length, size - offset);
      result.set(remaining.subarray(0, used), offset);
      remaining = remaining.subarray(used);
      offset += used;
    }
    return result;
  }
  let frame = null, drawId = 0, top = Infinity, bottom = 0, left = Infinity, right = 0;
  let gpuWidth = 0, gpuHeight = 0, gpuFormat = 0;
  function present(now) {
    drawId = 0;
    if (signal.aborted || top >= bottom) return;
    if (gpu) {
      gpu.drawTexture();
      gpu.canvas.hidden = false;
    } else {
      context.putImageData(frame, 0, 0, left, top, right-left, bottom-top);
    }
    left = Infinity; right = 0;
    top = Infinity;
    bottom = 0;
    countPaint(now);
  }
  try {
    while (!signal.aborted) {
      const header = await bytes(12);
      const view = new DataView(header.buffer, header.byteOffset, 12);
      const x = view.getUint16(0), y = view.getUint16(2);
      const width = view.getUint16(4), height = view.getUint16(6);
      const length = view.getUint32(8);
      if (length === 0) {
        if (width && height) {
          surface.width = width;
          surface.height = height;
        }
        continue;
      }
      if (x === 65534 || x === 65535) {
        const bpp = y / 8;
        if (![2,3,4].includes(bpp) || !width || !height || length > 34 * 1024 ** 2)
          throw new Error("Cuadro de video no válido.");
        const packet = await bytes(length);
        if (signal.aborted) break;
        if (gpu) {
          if (gpu.gl.isContextLost()) throw Error("Se perdió el contexto gráfico.");
          if (gpuWidth !== width || gpuHeight !== height || gpuFormat !== y) {
            gpu.allocate(width, height, y, 0);
            gpuWidth = width; gpuHeight = height; gpuFormat = y;
          }
        } else if (!frame || frame.width !== width || frame.height !== height) {
          frame = context.createImageData(width, height);
          surface.width = width;
          surface.height = height;
          top = 0; bottom = height; left = 0; right = width;
        }
        const output = frame && new Uint32Array(frame.data.buffer);
        const bands = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
        for (let pos = 0; pos < length;) {
          const compact = x === 65534;
          const col = compact ? bands.getUint16(pos) : 0;
          const row = bands.getUint16(pos + (compact ? 2 : 0));
          const span = compact ? bands.getUint16(pos+4) : width;
          const count = bands.getUint16(pos + (compact ? 6 : 2));
          pos += compact ? 8 : 4;
          if (!count || !span || row+count>height || col+span>width || pos+span*count*bpp>length)
            throw new Error("Rectángulo de video no válido.");
          if (gpu) {
            gpu.uploadRect(col, row, span, count, packet, pos);
            pos += span * count * bpp;
          } else {
            for (let line=0; line<count; line++) {
              let dst = (row+line)*width+col;
              const end = pos+span*bpp;
              if (bpp === 2) {
                for (; pos<end; pos+=2) {
                  const v = packet[pos] | packet[pos+1]<<8;
                  const r = v>>11, g = (v>>5)&63, b = v&31;
                  output[dst++] = 0xff000000 | ((b<<3|b>>2)<<16) | ((g<<2|g>>4)<<8) | (r<<3|r>>2);
                }
              } else {
                for (; pos<end; pos+=bpp)
                  output[dst++] = 0xff000000 | packet[pos]<<16 | packet[pos+1]<<8 | packet[pos+2];
              }
            }
          }
          left = Math.min(left,col); right = Math.max(right,col+span);
          top = Math.min(top, row);
          bottom = Math.max(bottom, row + count);
        }
        if (!drawId) drawId = requestAnimationFrame(present);
        continue;
      }
      if (length !== width * height * 4 || x + width > surface.width || y + height > surface.height)
        throw new Error("QEMU envió un rectángulo fuera de la pantalla.");
      const data = await bytes(length);
      if (signal.aborted) break;
      for (let i = 3; i < length; i += 4) data[i] = 255;
      const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, length);
      context.putImageData(new ImageData(rgba, width, height), x, y);
      notePaint();
    }
  } finally {
    if (drawId) cancelAnimationFrame(drawId);
    if (gpu) gpu.canvas.hidden = true;
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function drawSnapshot(signal) {
  const bitmap = await createImageBitmap(await api("screen", undefined, true));
  try {
    if (signal.aborted) return;
    if (surface.width !== bitmap.width || surface.height !== bitmap.height) {
      surface.width = bitmap.width;
      surface.height = bitmap.height;
    }
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
}

let acceleratedDisplay = null;
function workerDisplay(mode, signal, offscreen=false) {
  let canvas = el("gpu");
  const worker = new Worker("/video-worker.js");
  let transferred;
  try {
    if (offscreen) {
      const fresh = canvas.cloneNode(false);
      transferred = fresh.transferControlToOffscreen();
      canvas.replaceWith(fresh);
      canvas = fresh;
      acceleratedDisplay = null;
    } else {
      acceleratedDisplay ??= new GuestDisplay(canvas);
    }
  } catch (error) {
    worker.terminate();
    throw error;
  }
  return new Promise((resolve, reject) => {
    let pending = 0, settled = false;
    function finish(error) {
      if (settled) return;
      settled = true;
      worker.terminate();
      if (pending) cancelAnimationFrame(pending);
      signal.removeEventListener("abort", stop);
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.hidden = true;
      if (offscreen && canvas === el("gpu")) {
        const fresh = canvas.cloneNode(false);
        delete fresh.dataset.guestWidth;
        delete fresh.dataset.guestHeight;
        canvas.replaceWith(fresh);
      } else if (acceleratedDisplay) {
        acceleratedDisplay.state = null;
        acceleratedDisplay.pixels = null;
      }
      if (error) reject(error);
      else resolve();
    }
    function stop() { finish(); }
    function lost() { finish(new Error("Se perdió el contexto gráfico.")); }
    function draw(now) {
      pending = 0;
      try {
        const result = acceleratedDisplay.paint();
        if (result === "busy") pending = requestAnimationFrame(draw);
        if (result === "painted") {
          canvas.hidden = false;
          countPaint(now);
        }
      } catch (err) { finish(err); }
    }
    worker.onmessage = ({data}) => {
      if (settled) return;
      try {
        if (data === "painted") {
          countPaint(performance.now());
        } else if (data.type === "surface") {
          canvas.dataset.guestWidth = data.width;
          canvas.dataset.guestHeight = data.height;
          canvas.hidden = false;
        } else if (data === "dirty") {
          if (!pending) pending = requestAnimationFrame(draw);
        } else if (data.type === "layout") acceleratedDisplay.attach(data);
        else if (data.type === "error") finish(new Error(data.message));
      } catch (err) { finish(err); }
    };
    worker.onerror = () => finish(new Error("El navegador cerró el proceso de video."));
    signal.addEventListener("abort", stop, {once:true});
    canvas.addEventListener("webglcontextlost", lost, {once:true});
    try {
      if (offscreen) worker.postMessage({endpoint:mode,token,canvas:transferred},[transferred]);
      else worker.postMessage({endpoint:mode,token});
    } catch (err) { finish(err); }
  });
}

async function showDisplay(signal, mode) {
  if (mode === "video" && typeof el("gpu").transferControlToOffscreen === "function") {
    try { await workerDisplay(mode,signal,true); }
    catch { /* Older workers can lack a WebGL2 context or frame callbacks. */ }
  }
  if (!signal.aborted && mode !== "snapshot" && window.crossOriginIsolated && typeof SharedArrayBuffer === "function") {
    try { await workerDisplay(mode,signal); }
    catch { /* Keep a Canvas 2D console on browsers with unavailable GPU features. */ }
  }
  let direct = null;
  if (mode === "video" && !signal.aborted) {
    try {
      acceleratedDisplay ??= new GuestDisplay(el("gpu"));
      direct = acceleratedDisplay;
    } catch { /* Canvas 2D is available if WebGL2 is unsupported. */ }
  }
  while (!signal.aborted) {
    try {
      if (mode === "snapshot") {
        await drawSnapshot(signal);
        await delay(60);
        continue;
      }
      const response = await fetch("/api/" + mode + (mode === "video" ? "?rects=1" : ""), {headers:{"X-VM-Session":token}, cache:"no-store", signal});
      if (!response.ok || !response.body) throw new Error("Pantalla sin conexión.");
      await drawStream(response, signal, direct);
    } catch (err) {
      if (signal.aborted) break;
      if (direct) { direct = null; continue; }
      try { await drawSnapshot(signal); } catch { /* The guest may already be off. */ }
      await delay(500);
    }
  }
}

const compactLayout = matchMedia("(max-width:770px)");
function updateDisplay() {
  const visible = !document.hidden && (!compactLayout.matches || document.body.dataset.tab === "console");
  const mode = state.video ? "video" : (state.incremental ? "display" : "snapshot");
  if (displayTask && (!state.running || !visible || mode !== transport)) {
    displayTask.abort();
    displayTask = null;
    transport = "";
    newFrames = 0;
    if (!state.running) context.clearRect(0, 0, surface.width, surface.height);
  }
  if (state.running && visible && !displayTask) {
    transport = mode;
    displayTask = new AbortController();
    showDisplay(displayTask.signal, mode);
  }
}
compactLayout.addEventListener("change", updateDisplay);
document.addEventListener("visibilitychange", updateDisplay);

async function refresh() {
  if (!busy) {
    try {
      const next = await api("state");
      if (!busy) sync(next);
    } catch (err) {
      el("status").textContent=text("Disconnected","Sin conexión");
      el("error").textContent=err.message;
    }
  }
  setTimeout(refresh, document.hidden ? 4000 : 1200);
}
function send(events) {
  if(!state.running) return;
  inputQueue.push(...events);
  if(!inputActive) flush();
}
async function flush() {
  inputActive=true;
  try {
    while(inputQueue.length) await api("input",{events:inputQueue.splice(0,16)});
  } catch(err) { inputQueue=[]; el("error").textContent=err.message; }
  finally {inputActive=false;}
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
  const code=qcode(e.code); if(e.target !== viewport || !code || !state.running) return;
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
  const output = el("gpu").hidden ? screenEl : el("gpu");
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
    // Replace a queued movement while preserving clicks and key transitions.
    if (inputQueue.length >= 2 && inputQueue.slice(-2).every(event => event.type === "abs"))
      inputQueue.splice(-2);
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
setupLanguage(render);
refresh();
