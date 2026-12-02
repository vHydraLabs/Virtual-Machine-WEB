import {notice} from "./locale.mjs";
// QEMU provides packed RGB. Upload the changed strip without expanding its pixels in JS.
export function createVideo(canvas) {
  const gl = canvas.getContext("webgl2", {alpha:false, antialias:false, preserveDrawingBuffer:true});
  let width = 0, height = 0, format, shownSlot=-1;
  if (!gl) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw notice("The browser could not create a display surface.","El navegador no ofrece una superficie de video.");
    let image;
    return {name:"Canvas", reset(){width=height=0;shownSlot=-1;image=null;}, draw(frame){
      if (width!==frame.width || height!==frame.height) {
        canvas.width = width = frame.width; canvas.height = height = frame.height;
      }
      const step=frame.format==="bgrx"?4:3, bgr=frame.format!=="rgb";
      const flip=frame.slot!=null && frame.slot!==shownSlot;
      shownSlot=frame.slot;
      const rows=flip ? height : frame.rows, top=flip ? 0 : frame.top;
      const rgb=new Uint8Array(frame.buffer,flip ? 0 : frame.byteOffset || 0,width*rows*step);
      if(!image || image.width!==width || image.height!==rows) image=ctx.createImageData(width,rows);
      for (let i=0,j=0;i<rgb.length;i+=step,j+=4) {
        image.data[j]=rgb[i+(bgr?2:0)]; image.data[j+1]=rgb[i+1]; image.data[j+2]=rgb[i+(bgr?0:2)]; image.data[j+3]=255;
      }
      ctx.putImageData(image,0,top);
    }};
  }
  const program = gl.createProgram();
  function shader(type,source) {
    const s=gl.createShader(type); gl.shaderSource(s,source); gl.compileShader(s);
    if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(program,s); gl.deleteShader(s);
  }
  shader(gl.VERTEX_SHADER,`#version 300 es
    out vec2 uv;
    void main(){
      vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2);
      uv=vec2(p.x,1.0-p.y); gl_Position=vec4(p*2.0-1.0,0,1);
    }`);
  shader(gl.FRAGMENT_SHADER,`#version 300 es
    precision mediump float; in vec2 uv; uniform sampler2D screen; uniform bool swapRB; out vec4 color;
    void main(){vec3 p=texture(screen,uv).rgb; color=vec4(swapRB?p.bgr:p,1.0);}`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  const swizzle=gl.getUniformLocation(program,"swapRB");
  const textures=[],allocated=[];
  return {name:"WebGL 2",reset(){
    width=height=0; shownSlot=-1; allocated.length=0;
    for(const texture of textures) gl.deleteTexture(texture);
    textures.length=0;
  },draw(frame){
    const rgba=frame.format==="bgrx", channels=rgba?gl.RGBA:gl.RGB;
    const slot=frame.slot ?? 0;
    const fullDraw=slot!==shownSlot || width!==frame.width || height!==frame.height ||
      format!==frame.format || frame.rows===frame.height;
    if(!textures[slot]) {
      textures[slot]=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,textures[slot]); shownSlot=slot;
      for(const param of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D,param,gl.NEAREST);
    } else if(slot!==shownSlot) {
      gl.bindTexture(gl.TEXTURE_2D,textures[slot]); shownSlot=slot;
    }
    if(width!==frame.width || height!==frame.height || format!==frame.format) {
      format=frame.format; gl.uniform1i(swizzle,format!=="rgb");
      canvas.width=width=frame.width; canvas.height=height=frame.height;
      gl.viewport(0,0,width,height); allocated.length=0;
    }
    if(!allocated[slot]) {
      gl.texImage2D(gl.TEXTURE_2D,0,rgba?gl.RGBA8:gl.RGB8,width,height,0,channels,gl.UNSIGNED_BYTE,null);
      allocated[slot]=true;
    }
    if(frame.rows) {
      const pixels=new Uint8Array(frame.buffer,frame.byteOffset || 0,width*frame.rows*(rgba?4:3));
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,frame.top,width,frame.rows,channels,gl.UNSIGNED_BYTE,pixels);
    }
    // The context preserves the drawing buffer. Restrict rasterization to the
    // damaged rows unless a page flip or mode change replaced the whole image.
    if(!fullDraw) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0,height-frame.top-frame.rows,width,frame.rows);
    }
    gl.drawArrays(gl.TRIANGLES,0,3);
    if(!fullDraw) gl.disable(gl.SCISSOR_TEST);
  }};
}
