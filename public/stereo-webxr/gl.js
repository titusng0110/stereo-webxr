import { panel } from './geometry.js';

const vertex = `#version 300 es
uniform bool overlay;
uniform mat4 projection, view, model;
uniform vec2 size;
out highp vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  uv = vec2(p.x, 1.0 - p.y);
  gl_Position = overlay
    ? projection * view * model * vec4((p - .5) * size, 0., 1.)
    : vec4(p * 2. - 1., 0., 1.);
}`;

const fragment = `#version 300 es
precision highp float;
in highp vec2 uv;
uniform sampler2D image;
uniform bool overlay;
uniform vec2 pointer, size;
uniform float opacity;
out vec4 color;
void main() {
  color = texture(image, uv);
  if (overlay) {
    color.rgb *= color.a;
    color *= opacity;
    float d = length((uv - .5) * size - pointer);
    if (d < .005) color = d < .0035 ? vec4(1.) : vec4(.04,.08,.12,1.);
  }
}`;

function program(gl) {
  const result = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    gl.attachShader(result, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(result);
  if (!gl.getProgramParameter(result, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(result);
    gl.deleteProgram(result);
    throw Error('Shader link failed ' + error);
  }
  return result;
}

function check(gl, stage, code = gl.getError()) {
  if (!code) return;
  const name = ['INVALID_ENUM','INVALID_VALUE','INVALID_OPERATION','OUT_OF_MEMORY',
    'INVALID_FRAMEBUFFER_OPERATION','CONTEXT_LOST_WEBGL'].find(key => gl[key] === code);
  throw Object.assign(Error(stage + ' — ' + (name ?? 'GL error') + ' (' + code + ')'), { code });
}

// WebGL errors remain pending until read. Check only at the boundary with XR,
// before issuing app commands. Never forgive an error from an app draw/upload.
export function xrBoundary(gl) {
  const warned = new Set();
  return stage => {
    const code = gl.getError();
    if (!code) return;
    if (code !== gl.INVALID_ENUM) check(gl, stage, code);
    if (!warned.has(stage)) {
      console.warn('XR returned INVALID_ENUM (1280) during ' + stage);
      warned.add(stage);
    }
    check(gl, stage);
  };
}

function bind(gl, tex, min = gl.LINEAR) {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
}

export function upload(gl, { pixels, size, policy }) {
  const width = size.width / 2, height = size.height;
  const length = width * height * 4;
  function pair(mips) {
    const textures = [];
    try {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      for (const offset of [0, length]) {
        const texture = gl.createTexture();
        if (!texture) throw Error('Texture allocation failed');
        textures.push(texture);
        bind(gl, texture, mips ? gl[policy.minFilter] : gl.LINEAR);
        const levels = mips ? 1 + Math.floor(Math.log2(Math.max(width, height))) : 1;
        gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, width, height);
        check(gl, 'Texture allocation');
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE,
          new Uint8Array(pixels, offset, length));
        if (mips) gl.generateMipmap(gl.TEXTURE_2D);
        check(gl, 'Photo upload');
      }
      return { textures, fallback: policy.mipmaps && !mips };
    } catch (error) {
      textures.forEach(t => gl.deleteTexture(t));
      throw error;
    } finally {
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    }
  }
  try { return pair(policy.mipmaps); }
  catch (error) {
    if (!policy.mipmaps || gl.isContextLost() || error.code === gl.INVALID_ENUM) throw error;
    return pair(false);
  }
}

export function viewports(left, right, requested) {
  const a = left.viewport, b = right.viewport;
  const ambiguous = () => { throw Error('Ambiguous stereo viewports'); };
  if (!a.width || !a.height || a.width !== b.width || a.height !== b.height || a.y !== b.y) ambiguous();
  const shared = left.colorTexture === right.colorTexture;
  if (shared && a.x === b.x) {
    if (a.x || a.y || a.width % 2 || a.width !== (left.colorTextureWidth ?? requested.width)
        || a.height !== (left.colorTextureHeight ?? requested.height)) ambiguous();
    return [0, 1].map(i => ({ x: i*a.width/2, y: 0, width: a.width/2, height: a.height }));
  }
  if (shared && a.x + a.width !== b.x) ambiguous();
  return [a,b];
}

function paint(ctx, { dm, hover, count, message }) {
  const { width, height } = ctx.canvas;
  const scale = width / panel.width;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width/2, height/2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const box = (x,y,w,h,r,fill) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x-w/2,y-h/2,w,h,r);
    ctx.fill();
  };
  box(0, 0, 530, 190, 50, '#0b151df0');
  for (const dir of [-1,1]) {
    const active = dm !== (dir === 1 ? 80 : 10);
    const x = dir * panel.offset * scale;
    const side = panel.side * scale;
    box(x, 0, side, side, 35, active ? (dir === hover ? '#fff' : '#89efce') : '#536164');
    ctx.fillStyle = '#10231e';
    ctx.font = 'bold 86px sans-serif';
    ctx.fillText(dir < 0 ? '−' : '+', x, 6);
  }
  ctx.fillStyle = 'white';
  ctx.font = 'bold 48px sans-serif';
  ctx.fillText((dm/10).toFixed(1) + ' m', 0, -19);
  ctx.font = '28px sans-serif';
  ctx.fillText(count, 0, 35, 170);
  if (message) {
    box(0, 154, Math.min(width, ctx.measureText(message).width+100), 76, 30, '#0b151df0');
    ctx.fillStyle = 'white';
    ctx.fillText(message, 0, 154, width-40);
  }
  ctx.restore();
}

// The renderer owns a dedicated context. Leave no swapchain attachments
// behind after a pass, even when the runtime rejects an attachment.
export function renderer(gl) {
  const shader = program(gl);
  const uniform = Object.fromEntries(['overlay','projection','view','model','opacity','pointer','size']
    .map(key => [key, gl.getUniformLocation(shader, key)]));
  const fbo = gl.createFramebuffer();
  const ui = gl.createTexture();
  const ctx = new OffscreenCanvas(1240, 420).getContext('2d', { willReadFrequently: true });
  let last;
  // Detailed checks on startup and retries only. Avoid repeatedly querying
  // the driver between every draw command in the healthy steady state.
  const verified = new Set();
  const attach = target => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
  function pass(sub, v, texture, overlay, eye) {
    const label = (overlay ? 'Controls ' : 'Photo ') + eye;
    const detailed = !verified.has(label);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    try {
      attach(sub.colorTexture);
      if (detailed) check(gl, label + ' attachment');
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw Error(label + ' framebuffer incomplete');
      gl.viewport(v.x, v.y, v.width, v.height);
      if (overlay) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(v.x, v.y, v.width, v.height);
        gl.clearColor(0,0,0,0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (detailed) check(gl, label + ' clear');
      }
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (detailed) check(gl, label + ' draw');
    } finally {
      attach(null);
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (detailed) check(gl, label + ' cleanup');
    }
    if (!detailed) {
      const code = gl.getError();
      if (code) {
        verified.delete(label);
        check(gl, label + ' pass', code);
      }
    } else verified.add(label);
  }
  gl.useProgram(shader);
  gl.uniform2f(uniform.size, panel.width, panel.height);
  for (const flag of [gl.BLEND, gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST]) gl.disable(flag);
  bind(gl, ui);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, ctx.canvas.width, ctx.canvas.height);
  gl.bindTexture(gl.TEXTURE_2D, null);
  try { check(gl, 'Controls texture setup'); }
  catch (error) {
    destroy();
    throw error;
  }
  function destroy() {
    gl.useProgram(null);
    gl.deleteProgram(shader);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(ui);
  }
  return {
    photo(subs, ports, textures) {
      gl.uniform1i(uniform.overlay, 0);
      subs.forEach((s,i) => pass(s,ports[i],textures[i],false,i ? 'right' : 'left'));
    },
    controls(views, subs, model, hit, opacity, info) {
      const key = JSON.stringify(info);
      if (key !== last) {
        paint(ctx, info);
        // Use the same typed-array path as the photos. Avoid a browser
        // canvas-to-texture conversion while XR owns the swapchain.
        const { width, height } = ctx.canvas;
        const pixels = ctx.getImageData(0, 0, width, height).data;
        gl.bindTexture(gl.TEXTURE_2D, ui);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE,
          new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
        check(gl, 'Panel upload');
        last = key;
      }
      gl.uniform1i(uniform.overlay, 1);
      gl.uniform1f(uniform.opacity, opacity);
      gl.uniform2f(uniform.pointer, hit?.x ?? 2, -(hit?.y ?? 2));
      gl.uniformMatrix4fv(uniform.model, false, model);
      for (let i = 0; i < views.length; i++) {
        const view = views[i];
        gl.uniformMatrix4fv(uniform.projection, false, view.projectionMatrix);
        gl.uniformMatrix4fv(uniform.view, false, view.transform.inverse.matrix);
        const sub = subs[i];
        pass(sub, sub.viewport, ui, true, view.eye ?? i);
      }
    },
    destroy,
  };
}
