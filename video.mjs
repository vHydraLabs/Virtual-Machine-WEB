import {notice} from "./locale.mjs";
// QEMU provides packed RGB. Upload the changed strip without expanding its pixels in JS.
export function createVideo(canvas) {
  const gl = canvas.getContext("webgl2", {alpha:false, antialias:false, preserveDrawingBuffer:true});
  let width = 0, height = 0, format;
  if (!gl) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw notice("The browser could not create a display surface.","El navegador no ofrece una superficie de video.");
    return {name:"Canvas", reset(){width=height=0;}, draw(frame){
      if (width!==frame.width || height!==frame.height) {
        canvas.width = width = frame.width; canvas.height = height = frame.height;
      }
      const step=frame.format==="bgrx"?4:3, bgr=frame.format!=="rgb";
      const rgb = new Uint8Array(frame.buffer,frame.byteOffset || 0,width*frame.rows*step);
      const img = ctx.createImageData(width,frame.rows);
      for (let i=0,j=0;i<rgb.length;i+=step,j+=4) {
        img.data[j]=rgb[i+(bgr?2:0)]; img.data[j+1]=rgb[i+1]; img.data[j+2]=rgb[i+(bgr?0:2)]; img.data[j+3]=255;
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
    precision mediump float; in vec2 uv; uniform sampler2D screen; uniform bool swapRB; out vec4 color;
    void main(){vec3 p=texture(screen,uv).rgb; color=vec4(swapRB?p.bgr:p,1.0);}`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program); gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  for (const param of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D,param,gl.NEAREST);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  const swizzle=gl.getUniformLocation(program,"swapRB");
  return {name:"WebGL 2",reset(){width=height=0;},draw(frame){
    const rgba=frame.format==="bgrx", channels=rgba?gl.RGBA:gl.RGB;
    if (width!==frame.width || height!==frame.height || format!==frame.format) {
      format=frame.format; gl.uniform1i(swizzle,format!=="rgb");
      canvas.width=width=frame.width; canvas.height=height=frame.height; gl.viewport(0,0,width,height);
      gl.texImage2D(gl.TEXTURE_2D,0,rgba?gl.RGBA8:gl.RGB8,width,height,0,channels,gl.UNSIGNED_BYTE,null);
    }
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,frame.top,width,frame.rows,channels,gl.UNSIGNED_BYTE,new Uint8Array(frame.buffer,frame.byteOffset || 0,width*frame.rows*(rgba?4:3)));
    gl.drawArrays(gl.TRIANGLES,0,3);
  }};
}
