"use strict";
// Shared header: owner (0 free, 1 writer, 2 renderer), pending, then one
// [left, right) damage interval for each group of 16 framebuffer rows.
const BAND_HEIGHT = 16;
let shared, pixels, width = 0, height = 0, format = -1, bpp = 0;
let direct = null, drawPending = false;
function configure(w, h, nativeFormat) {
  if (w === width && h === height && nativeFormat === format) return;
  const bytesPerPixel = nativeFormat === 0 ? 4 : nativeFormat / 8;
  if (!w || !h || ![2,3,4].includes(bytesPerPixel) || w*h*bytesPerPixel > 64*1024**2)
    throw Error("Dimensiones de video no válidas.");
  width = w; height = h; format = nativeFormat; bpp = bytesPerPixel;
  if (direct) {
    direct.allocate(w,h,nativeFormat,0);
    postMessage({type:"surface",width:w,height:h});
    return;
  }
  shared = new Int32Array(new SharedArrayBuffer((2 + 2*Math.ceil(h/BAND_HEIGHT))*4));
  pixels = new Uint8Array(new SharedArrayBuffer(w*h*bpp));
  for (let i=2; i<shared.length; i+=2) shared[i] = w;
  postMessage({type:"layout", width, height, format, state:shared.buffer, pixels:pixels.buffer});
}
function lock() {
  let owner;
  while ((owner = Atomics.compareExchange(shared, 0, 0, 1)) !== 0) Atomics.wait(shared, 0, owner);
}
function mark(x, y, w, h) {
  const end = 2 + 2*Math.ceil((y+h)/BAND_HEIGHT);
  for (let i=2 + 2*Math.floor(y/BAND_HEIGHT); i<end; i+=2) {
    shared[i] = Math.min(shared[i], x);
    shared[i+1] = Math.max(shared[i+1], x+w);
  }
}
function publish(changed) {
  const notify = changed && Atomics.exchange(shared, 1, 1) === 0;
  Atomics.store(shared, 0, 0);
  Atomics.notify(shared, 0, 1);
  if (notify) postMessage("dirty");
}

function updateRect(x,y,w,h,data,offset) {
  if (direct) {
    direct.uploadRect(x,y,w,h,data,offset);
    return;
  }
  const stride=w*bpp;
  if (w===width) pixels.set(data.subarray(offset,offset+h*stride),y*width*bpp);
  else for (let row=0;row<h;row++) {
    const start=offset+row*stride;
    pixels.set(data.subarray(start,start+stride),((y+row)*width+x)*bpp);
  }
  mark(x,y,w,h);
}

function presentDirect() {
  if (drawPending) return;
  drawPending=true;
  requestAnimationFrame(() => {
    drawPending=false;
    direct.drawTexture();
    postMessage("painted");
  });
}

async function receive(endpoint, token) {
  const res = await fetch("/api/" + endpoint + (endpoint === "video" ? "?rects=1&codec=lz4" : ""), {headers:{"X-VM-Session":token},cache:"no-store"});
  if (!res.ok || !res.body) throw Error("QEMU cerró la salida de video.");
  const reader = res.body.getReader();
  const header = new Uint8Array(12), fields = new DataView(header.buffer);
  let chunk = new Uint8Array(0), cursor = 0, scratch = new Uint8Array(0), decoded = new Uint8Array(0);
  async function readInto(target, length) {
    let offset = 0;
    while (offset < length) {
      if (cursor === chunk.length) {
        const next = await reader.read();
        if (next.done) throw Error("Terminó el flujo de video.");
        chunk = next.value; cursor = 0;
      }
      const size = Math.min(length-offset, chunk.length-cursor);
      target.set(chunk.subarray(cursor,cursor+size),offset);
      cursor += size; offset += size;
    }
  }
  try {
    while (true) {
      await readInto(header,12);
      let x = fields.getUint16(0);
      const y = fields.getUint16(2);
      const w = fields.getUint16(4), h = fields.getUint16(6);
      let length = fields.getUint32(8);
      if (!length) {
        if (w && h) configure(w,h,0);
        continue;
      }
      if (length > 34*1024**2) throw Error("Cuadro de video demasiado grande.");
      if (x >= 65533) configure(w,h,y);
      else if ((!direct && !pixels) || x+w > width || y+h > height || length !== w*h*4) throw Error("Rectángulo de video no válido.");
      let data;
      if (chunk.length-cursor >= length) {
        data = chunk.subarray(cursor,cursor+length);
        cursor += length;
      } else {
        if (scratch.length < length) scratch = new Uint8Array(length);
        await readInto(scratch,length);
        data = scratch;
      }
      if (x === 65533) {
        if (length < 5) throw Error("Paquete comprimido incompleto.");
        const rawSize = new DataView(data.buffer,data.byteOffset,4).getUint32(0);
        if (!rawSize || rawSize>34*1024**2) throw Error("Tamaño de video no válido.");
        if (decoded.length < rawSize) decoded = new Uint8Array(rawSize);
        if (typeof unpackVideoBlock === "undefined") importScripts("/video-codec.js");
        const target = decoded.subarray(0,rawSize);
        unpackVideoBlock(data,length,target);
        data = target; length = rawSize; x = 65534;
      }
      if (!direct) lock();
      let changed = false;
      try {
        if (x === 65534) {
          let offset = 0;
          while (offset < length) {
            const left = data[offset]<<8 | data[offset+1], top = data[offset+2]<<8 | data[offset+3];
            const span = data[offset+4]<<8 | data[offset+5], rows = data[offset+6]<<8 | data[offset+7];
            offset += 8;
            const stride = span*bpp, end = offset+stride*rows;
            if (!span || !rows || left+span>width || top+rows>height || end>length)
              throw Error("Rectángulo fuera de la pantalla.");
            updateRect(left,top,span,rows,data,offset);
            offset = end;
          }
        } else if (x === 65535) {
          let offset = 0;
          while (offset < length) {
            const row = (data[offset]<<8) | data[offset+1], count = (data[offset+2]<<8) | data[offset+3];
            offset += 4;
            const end = offset + count*width*bpp;
            if (!count || row+count>height || end>length) throw Error("Banda de video no válida.");
            updateRect(0,row,width,count,data,offset);
            offset = end;
          }
        } else {
          updateRect(x,y,w,h,data,0);
        }
        changed = true;
      } finally {
        if (!direct) publish(changed);
        else if (changed) presentDirect();
      }
    }
  } finally { await reader.cancel().catch(()=>{}); }
}
globalThis.onmessage = async ({data}) => {
  try {
    if (data.canvas) {
      if (typeof requestAnimationFrame !== "function") throw Error("El worker no ofrece sincronización vertical.");
      importScripts("/gpu.js");
      direct = new GuestDisplay(data.canvas);
      data.canvas.addEventListener("webglcontextlost", () => postMessage({type:"error",message:"Se perdió WebGL2."}));
    }
    await receive(data.endpoint,data.token);
  } catch (err) { postMessage({type:"error",message:err.message}); }
};
