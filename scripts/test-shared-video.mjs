import {SharedDisplay} from "../shared-video.mjs";
import {createVideo} from "../video.mjs";
import assert from "node:assert/strict";

globalThis.document={hidden:true}; // Drive each capture explicitly.
const width=4,height=3,stride=width*4,size=stride*height,vram=128;
const memory=new SharedArrayBuffer(512), regs=new Uint16Array(memory,32,10);
regs.set([0xb0c5,width,height,32,1,0,width,0,0,0]);
const pages=Array.from({length:3},(_,i)=>new Uint8Array(memory,vram+i*size,size).fill(i+1));
const canvasPixels=new Uint8Array(size),textures=[],draws=[];
let allocations=0;
const ctx={
  createImageData(w,h){allocations++;return {width:w,height:h,data:new Uint8Array(w*h*4)};},
  putImageData:(image,_x,y)=>canvasPixels.set(image.data,y*stride)
};
const canvas=createVideo({getContext:type=>type==="2d" ? ctx : null});
const display=new SharedDisplay(frame=>{
  const {slot,top,rows}=frame;
  textures[slot]??=new Uint8Array(size);
  textures[slot].set(new Uint8Array(frame.buffer,frame.byteOffset,stride*rows),top*stride);
  const expected=pages[regs[9]/height];
  assert.deepEqual(textures[slot],expected);
  canvas.draw(frame);
  for(let i=0;i<size;i+=4)
    assert.deepEqual([...canvasPixels.subarray(i,i+4)],[expected[i+2],expected[i+1],expected[i],255]);
  draws.push([slot,top,rows]);
},error=>{throw error;});
for(const target of [30,60,120]) {
  display.set({target,width,height,format:"bgrx",memory,offset:vram,regs:32,vram,capacity:size*3});
  assert.equal(display.period,1000/target);
}
display.paint();
display.paint();
regs[9]=height;display.paint();
regs[9]=0;display.paint();
pages[0][stride+2]=90;display.paint();
assert.equal(allocations,2);
assert.deepEqual(draws,[[0,0,height],[1,0,height],[0,0,0],[0,1,1]]);
pages[2].set(pages[0]);regs[9]=2*height;display.paint();
assert.equal(draws.length,4);
pages[2][size-2]=42;display.paint();
assert.equal(draws.length,5);
regs[9]=3*height;display.paint();
regs[4]=0;display.paint();
assert.equal(draws.length,5);
display.stop();
console.log("Shared VGA page flips, partial uploads, cache eviction and Canvas fallback passed.");
