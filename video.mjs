import {notice} from "./locale.mjs";
// QEMU provides packed RGB. Upload the changed strip without expanding its pixels in JS.
export function createVideo(canvas) {
  const gl = canvas.getContext("webgl2", {alpha:false, antialias:false, preserveDrawingBuffer:true});
  let width = 0, height = 0;
  if (!gl) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw notice("The browser could not create a display surface.","El navegador no ofrece una superficie de video.");
    return {name:"Canvas", reset(){width=height=0;}, draw(frame){
      if (width!==frame.width || height!==frame.height) {
        canvas.width = width = frame.width; canvas.height = height = frame.height;
      }
      const rgb = new Uint8Array(frame.buffer,0,width*frame.rows*3);
      const img = ctx.createImageData(width,frame.rows);
      for (let i=0,j=0;i<rgb.length;i+=3,j+=4) {
        img.data[j]=rgb[i]; img.data[j+1]=rgb[i+1]; img.data[j+2]=rgb[i+2]; img.data[j+3]=255;
      }
      ctx.putImageData(img,0,frame.top);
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
    precision mediump float; in vec2 uv; uniform sampler2D screen; out vec4 color;
    void main(){color=vec4(texture(screen,uv).rgb,1.0);}`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program); gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  for (const param of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D,param,gl.NEAREST);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  return {name:"WebGL 2",reset(){width=height=0;},draw(frame){
    if (width!==frame.width || height!==frame.height) {
      canvas.width=width=frame.width; canvas.height=height=frame.height; gl.viewport(0,0,width,height);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB8,width,height,0,gl.RGB,gl.UNSIGNED_BYTE,null);
    }
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,frame.top,width,frame.rows,gl.RGB,gl.UNSIGNED_BYTE,new Uint8Array(frame.buffer,0,width*frame.rows*3));
    gl.drawArrays(gl.TRIANGLES,0,3);
  }};
}
