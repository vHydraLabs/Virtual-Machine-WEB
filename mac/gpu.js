"use strict";
class GuestDisplay {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", {alpha:false, antialias:false, depth:false, stencil:false, preserveDrawingBuffer:false});
    if (!this.gl) throw Error("WebGL2 no está disponible.");
    const gl = this.gl;
    const shader = (type, source) => {
      const id = gl.createShader(type);
      gl.shaderSource(id,source); gl.compileShader(id);
      if (!gl.getShaderParameter(id,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(id));
      return id;
    };
    const vert = shader(gl.VERTEX_SHADER,`#version 300 es
      out vec2 uv;
      void main() {
        vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
        gl_Position=vec4(p*2.-1.,0.,1.); uv=vec2(p.x,1.-p.y);
      }`);
    const frag = shader(gl.FRAGMENT_SHADER,`#version 300 es
      precision highp float;
      precision highp int;
      uniform sampler2D image;
      uniform int format;
      in vec2 uv;
      out vec4 color;
      void main() {
        vec4 p=texture(image,uv);
        if (format==16) {
          ivec2 bytes=ivec2(p.rg*255.+.5);
          int v=bytes.x|(bytes.y<<8);
          color=vec4(float((v>>11)&31)/31.,float((v>>5)&63)/63.,float(v&31)/31.,1.);
        } else color=vec4(format==0?p.rgb:p.bgr,1.);
      }`);
    this.program=gl.createProgram();
    gl.attachShader(this.program,vert); gl.attachShader(this.program,frag); gl.linkProgram(this.program);
    gl.deleteShader(vert); gl.deleteShader(frag);
    if (!gl.getProgramParameter(this.program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(this.program));
    gl.useProgram(this.program);
    this.formatUniform=gl.getUniformLocation(this.program,"format");
    this.maxSize=gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.texture=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,this.texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  }
  attach(layout) {
    this.allocate(layout.width, layout.height, layout.format, layout.width);
    this.state=new Int32Array(layout.state);
    this.pixels=new Uint8Array(layout.pixels);
  }
  allocate(width, height, format, sourceStride) {
    const gl=this.gl;
    if (width>this.maxSize || height>this.maxSize) throw Error("La resolución supera la textura disponible.");
    if (gl.isContextLost()) throw Error("WebGL2 perdió la pantalla.");
    this.checkUpload = true;
    this.bpp=format===0 ? 4 : format/8;
    this.pixelFormat=this.bpp===2 ? gl.RG : this.bpp===3 ? gl.RGB : gl.RGBA;
    const internal=this.bpp===2 ? gl.RG8 : this.bpp===3 ? gl.RGB8 : gl.RGBA8;
    this.canvas.width=width; this.canvas.height=height;
    gl.viewport(0,0,width,height);
    gl.uniform1i(this.formatUniform,format);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH,sourceStride);
    gl.texImage2D(gl.TEXTURE_2D,0,internal,width,height,0,this.pixelFormat,gl.UNSIGNED_BYTE,null);
  }
  uploadRect(x, y, width, height, bytes, offset) {
    const gl=this.gl;
    gl.texSubImage2D(gl.TEXTURE_2D,0,x,y,width,height,this.pixelFormat,gl.UNSIGNED_BYTE,bytes,offset);
    this.verifyUpload();
  }
  verifyUpload() {
    if (this.checkUpload) {
      this.checkUpload = false;
      if (this.gl.getError() !== this.gl.NO_ERROR) throw Error("La GPU rechazó el formato de la textura.");
    }
  }
  drawTexture() {
    this.gl.drawArrays(this.gl.TRIANGLES,0,3);
  }
  paint() {
    const gl=this.gl, state=this.state;
    if (!state || !Atomics.load(state,1)) return "idle";
    if (Atomics.compareExchange(state,0,0,2)!==0) return "busy";
    const {width,height}=this.canvas;
    try {
      for (let i=2;i<state.length;) {
        const x=state[i],right=state[i+1],y=(i-2)/2*16;
        if (right<=x) {i+=2; continue;}
        do {
          state[i]=width; state[i+1]=0; i+=2;
        } while(i<state.length && state[i]===x && state[i+1]===right);
        const h=Math.min(height,(i-2)/2*16)-y;
        gl.texSubImage2D(gl.TEXTURE_2D,0,x,y,right-x,h,this.pixelFormat,gl.UNSIGNED_BYTE,
                         this.pixels,(y*width+x)*this.bpp);
      }
      Atomics.store(state,1,0);
    } finally {
      Atomics.store(state,0,0); Atomics.notify(state,0,1);
    }
    this.verifyUpload();
    this.drawTexture();
    return "painted";
  }
}
