import { disabled, navigation, settings } from './geometry.js';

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
uniform vec2 pointer, size, region;
uniform vec4 focusRect, atlasRegion;
uniform float opacity, phase;
out vec4 color;
void main() {
  if (overlay && phase >= 0.) {
    vec2 q = uv - .5;
    float r = length(q);
    float aa = max(fwidth(r), .002);
    float disk = 1. - smoothstep(.47 - aa, .47 + aa, r);
    float ring = 1. - smoothstep(.043 - aa, .043 + aa, abs(r - .31));
    float sweep = fract(atan(q.y, q.x) / 6.2831853 - phase);
    float light = smoothstep(.12, .95, sweep);
    vec4 ink = mix(vec4(.16,.25,.27,1.), vec4(.57,.94,.82,1.), light);
    color = disk * mix(vec4(.024,.048,.061,.88), ink, ring);
    return;
  }
  color = texture(image, overlay ? atlasRegion.xy + uv * atlasRegion.zw : uv * region);
  if (overlay) {
    color.rgb *= color.a;
    color *= opacity;
    vec2 pos = (uv - .5) * size;
    vec2 edge = abs(pos - focusRect.xy) - focusRect.zw + .011;
    float dist = length(max(edge, 0.)) + min(max(edge.x, edge.y), 0.) - .011;
    if (abs(dist) < .0021) color = vec4(1.);
    float d = length(pos - pointer);
    if (d < .005) color = d < .0035 ? vec4(1.) : vec4(.04,.08,.12,1.);
  }
}`;

export function program(gl, vs = vertex, fs = fragment) {
  const result = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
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

// Immutable storage for both slots is created before the first photo load.
// A mixed album can switch filtering without replacing the texture objects.
export function createPhotoSlots(gl, capacity, mipmaps, count = 2) {
  const slots = [];
  const destroy = () => {
    for (const slot of slots) for (const texture of slot.textures) gl.deleteTexture(texture);
    slots.length = 0;
  };
  const width = capacity.width/2, height = capacity.height;
  try {
    for (let i=0;i<count;i++) {
      const textures = [];
      slots.push({fixed:true,capacity,mips:mipmaps,textures});
      for (let eye=0;eye<2;eye++) {
        const t = gl.createTexture();
        if (!t) throw Error('Texture allocation failed');
        textures.push(t);
        bind(gl,t);
        const levels = mipmaps ? 1 + Math.floor(Math.log2(Math.max(width,height))) : 1;
        gl.texStorage2D(gl.TEXTURE_2D,levels,gl.RGBA8,width,height);
        check(gl,'Photo workspace');
      }
    }
    return {slots,destroy};
  } catch (error) {
    destroy();
    if (mipmaps && !gl.isContextLost()) return createPhotoSlots(gl,capacity,false,count);
    throw error;
  } finally {
    gl.bindTexture(gl.TEXTURE_2D,null);
  }
}

// A large pair can be 192 MB before mipmaps. Limit how much gets submitted
// in any one XR callback and keep the previous photo intact until both eyes
// are complete. The caller owns the result only after step() returns a pair.
export function beginUpload(gl, { pixels, size, policy }, capacity = size, spare = null, first = false) {
  const width = size.width / 2, height = size.height;
  const rowBytes = width * 4;
  const batchRows = Math.max(1, Math.floor((first ? 16 : 8) * 1024 * 1024 / rowBytes));
  let textures = spare?.textures ?? [], row = 0, eye = 0, mips = policy.mipmaps;
  const fixed = spare?.fixed;
  if (fixed) {
    if (size.width > capacity.width || size.height > capacity.height)
      throw Error('Photo exceeds session workspace');
    mips = mips && spare.mips;
  }

  function cancel() {
    if (!fixed) for (const texture of textures) gl.deleteTexture(texture);
    textures = [];
    eye = row = 0;
  }
  if (!fixed && spare && (spare.capacity.width !== capacity.width ||
      spare.capacity.height !== capacity.height || spare.mips !== mips)) cancel();
  function take() {
    const result = { textures, capacity, mips, fallback: policy.mipmaps && !mips };
    textures = [];
    return result;
  }
  function step() {
    try {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      let budget = batchRows;
      while (budget > 0) {
        if (!textures[eye]) {
          const texture = gl.createTexture();
          if (!texture) throw Error('Texture allocation failed');
          textures.push(texture);
          bind(gl, texture, mips ? gl[policy.minFilter] : gl.LINEAR);
          const levels = mips ? 1 + Math.floor(Math.log2(Math.max(capacity.width/2, capacity.height))) : 1;
          gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, capacity.width/2, capacity.height);
          check(gl, 'Texture allocation');
        } else {
          gl.bindTexture(gl.TEXTURE_2D, textures[eye]);
          if (fixed && !row) gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,
            mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        }

        const count = Math.min(budget, height - row);
        const offset = (eye * height + row) * rowBytes;
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, width, count, gl.RGBA, gl.UNSIGNED_BYTE,
          new Uint8Array(pixels, offset, count * rowBytes));
        row += count;
        budget -= count;
        if (row === height && mips) gl.generateMipmap(gl.TEXTURE_2D);
        check(gl, 'Photo upload');
        if (row === height) {
          if (++eye === 2) return take();
          row = 0;
          if (height > batchRows) break;
        }
      }
    } catch (error) {
      if (fixed) {
        if (!mips || gl.isContextLost() || error.code !== gl.OUT_OF_MEMORY) throw error;
        row = eye = 0;
        mips = false;
        return null;
      }
      cancel();
      if (!mips || gl.isContextLost() || error.code === gl.INVALID_ENUM) throw error;
      mips = false;
    } finally {
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    }
    return null;
  }
  return { step, cancel, take };
}

export function upload(gl, image) {
  const task = beginUpload(gl, image);
  let pair;
  do { pair = task.step(); } while (!pair);
  return pair;
}

// Called only for a verified stereo-left-right, non-array quad. Some runtimes
// reuse the viewport object between calls, so snapshot the first eye immediately.
export function quadSubImage(binding, layer, frame, eye, out = {viewport:{}}) {
  const sub = binding.getSubImage(layer, frame, eye);
  const { x, y, width, height } = sub.viewport;
  out.colorTexture = sub.colorTexture;
  out.colorTextureWidth = sub.colorTextureWidth || sub.textureWidth;
  out.colorTextureHeight = sub.colorTextureHeight || sub.textureHeight;
  const v = out.viewport;
  v.x = x; v.y = y; v.width = width; v.height = height;
  return out;
}

export function viewports(left, right, requested, layer, scratch = [{},{}]) {
  const a = left.viewport, b = right.viewport;
  const shared = left.colorTexture === right.colorTexture;
  const width = left.colorTextureWidth || right.colorTextureWidth || layer?.textureWidth;
  const height = left.colorTextureHeight || right.colorTextureHeight || layer?.textureHeight;
  const equal = a.width > 0 && a.height > 0 && a.width === b.width && a.height === b.height;
  const adjacent = equal && a.y === b.y && a.x + a.width === b.x;
  const split = (w,h) => {
    for (let i=0;i<2;i++) {
      const v = scratch[i];
      v.x = i*w/2; v.y = 0; v.width = w/2; v.height = h;
    }
    return scratch;
  };

  if (left.colorTexture && right.colorTexture) {
    if (!shared && equal) return [a,b];
    // Prefer explicit, non-overlapping eye rectangles, including subregions.
    if (adjacent && (!width || b.x+b.width <= width) && (!height || b.y+b.height <= height))
      return [a,b];

    // The *attachment* dimensions describe both eyes, even when getSubImage
    // returns the same eye-sized viewport twice or reports empty rectangles.
    if (shared && width > 0 && width % 2 === 0 && height > 0 &&
        (!right.colorTextureWidth || right.colorTextureWidth === width) &&
        (!right.colorTextureHeight || right.colorTextureHeight === height))
      return split(width, height);

    // Older bindings may omit attachment dimensions. Accept only an exact
    // match for the requested packed rectangle or its two canonical halves.
    if (shared && requested && (!width || width === requested.width) &&
        (!height || height === requested.height) && [a,b].every(v =>
          v.y === 0 && v.height === requested.height &&
          ((v.x === 0 && v.width === requested.width) ||
           (v.width === requested.width/2 && (v.x === 0 || v.x === v.width)))))
      return split(requested.width, requested.height);
  }
  const rect = v => [v.x,v.y,v.width,v.height].join(',');
  throw Error('Stereo viewport mismatch · ' + (shared ? 'shared' : 'separate') +
    ' · texture ' + (width || '?') + '×' + (height || '?') +
    ' · L ' + rect(a) + ' · R ' + rect(b) +
    ' · requested ' + requested?.width + '×' + requested?.height);
}

// One session texture, two independently placed rectangles. A small gutter
// separates the two sets of texels when the GPU samples their borders.
const density = 1500;
const navHeight = Math.round(navigation.height*density);
const sideTop = navHeight+4;
export const atlasWidth = Math.round(navigation.width*density);
export const atlasHeight = sideTop+Math.round(settings.height*density);
const sideWidth = Math.round(settings.width*density);
const sideLeft = (atlasWidth-sideWidth)/2;
const selected = (button,cursor) => button.action === 'jump' && button.index <= cursor && cursor < button.end;

export function paintPanel(ctx, { dm, panels, cursor, total, message }) {
  ctx.clearRect(0,0,atlasWidth,atlasHeight);
  ctx.save();
  ctx.translate(atlasWidth/2,navHeight/2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const box = (x,y,w,h,r,fill) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect((x-w/2)*density,(-y-h/2)*density,w*density,h*density,r*density);
    ctx.fill();
  };
  const text = (label,x,y,font,fill,max) => {
    ctx.fillStyle = fill;
    ctx.font = font + 'px system-ui, sans-serif';
    ctx.fillText(label,x*density,-y*density,max*density);
  };
  const mint = '#91efd1', white = '#f4fcfa', dark = '#092721';
  for (const panel of panels) {
    if (panel.across) ctx.translate(0,sideTop+(atlasHeight-sideTop)/2-navHeight/2);
    box(0,0,panel.width,panel.height,.034,'#0b171df7');
    if (panel.across) {
      text((dm/10).toFixed(1)+' m',0,.055,'bold 58',white,.17);
    } else {
      text((cursor+1)+' / '+total,0,.117,'bold 42',white,.23);
      if (message) text(message,0,.049,'500 29','#c5dadb',.83);
      else box(0,.049,.834,.002,.001,'#345056');
    }
    for (const button of panel.buttons) {
      const {action,label,x,y,width:w,height:h} = button;
      const off = disabled(button,dm);
      const jump = action === 'jump';
      const active = selected(button,cursor);
      const distance = action === 'nearer' || action === 'farther';
      const accent = active || distance;
      const fill = off ? '#19262c' : accent ? mint : jump ? '#263c46' :
        action === 'exit' ? '#26363e' : '#20504c';
      box(x,y,w,h,.013,fill);
      const font = distance ? 'bold 80' : jump ? 'bold 44' : '600 45';
      text(label,x,y,font,off ? '#65757a' : accent ? dark : white,w-.012);
      if (active) box(x,y-.027,.025,.003,.0015,'#136454');
    }
  }
  ctx.restore();
}

// The renderer owns a dedicated context. Leave no swapchain attachments
// behind after a pass, even when the runtime rejects an attachment.
export function renderer(gl) {
  const shader = program(gl);
  const uniform = Object.fromEntries(['overlay','projection','view','model','opacity','pointer','size','phase','region','focusRect','atlasRegion']
    .map(key => [key, gl.getUniformLocation(shader, key)]));
  const fbo = gl.createFramebuffer();
  const ui = gl.createTexture();
  const ctx = new OffscreenCanvas(atlasWidth,atlasHeight).getContext('2d', { willReadFrequently: true });
  function updateRect(x,y,width,height) {
    const pixels = ctx.getImageData(x,y,width,height).data;
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
  }
  let last, depth;
  // Keep the original color-only XR attachment path for photos and UI.
  // Prefer the projection swapchain's depth texture. If the runtime omits
  // it, allocate one shared 16-bit depth buffer at the first projection frame.
  function prepareDepth(subs) {
    if (depth || subs[0].depthStencilTexture) return;
    let width=0,height=0;
    for (const s of subs) {
      width=Math.max(width,s.colorTextureWidth || s.viewport.x+s.viewport.width);
      height=Math.max(height,s.colorTextureHeight || s.viewport.y+s.viewport.height);
    }
    depth=gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER,depth);
    gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,width,height);
    gl.bindRenderbuffer(gl.RENDERBUFFER,null);
    check(gl,'Input depth setup');
  }
  // Both eyes usually share a single swapchain target. Keep it bound for
  // both draws to avoid a second framebuffer transition on tiled GPUs.
  const verified = new Set();
  const insetPorts = [{},{}];
  const attach = target => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
  function pass(subs, ports, textures, views, panels, opacity, spinner, inset, inputs, hit) {
    const label = views ? 'Controls' : 'Photo';
    const detailed = !verified.has(label);
    let target;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    try {
      if (views) gl.enable(gl.SCISSOR_TEST);
      for (let i = 0; i < subs.length; i++) {
        const sub = subs[i];
        const v = ports ? ports[i] : sub.viewport;
        const eye = detailed ? label + (i ? ' right' : ' left') : '';
        if (!target || target !== sub.colorTexture) {
          target = sub.colorTexture;
          attach(target);
          if (detailed) check(gl, eye + ' attachment');
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
            throw Error(label + ' framebuffer incomplete');
          // Clear unused texels once per attachment, never between eyes on
          // a shared target. The active image stays at its original scale.
          if (inset) {
            gl.clearColor(0,0,0,0);
            gl.clear(gl.COLOR_BUFFER_BIT);
          }
        }
        gl.viewport(v.x, v.y, v.width, v.height);
        if (views) {
          gl.scissor(v.x, v.y, v.width, v.height);
          gl.clearColor(0,0,0,0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          if (detailed) check(gl, eye + ' clear');
          if (!opacity && !spinner && !inputs?.visible) continue;
          gl.uniformMatrix4fv(uniform.projection, false, views[i].projectionMatrix);
          gl.uniformMatrix4fv(uniform.view, false, views[i].transform.inverse.matrix);
          gl.bindTexture(gl.TEXTURE_2D, ui);
          if (opacity) {
            gl.uniform1f(uniform.phase, -1);
            for (const panel of panels) {
              const point = hit?.panel === panel ? hit : null;
              const focus = point?.button;
              if (focus) gl.uniform4f(uniform.focusRect,focus.x,-focus.y,focus.width/2,focus.height/2);
              else gl.uniform4f(uniform.focusRect,2,2,0,0);
              gl.uniform2f(uniform.pointer,point?.x ?? 2,-(point?.y ?? 2));
              if (panel.across)
                gl.uniform4f(uniform.atlasRegion,sideLeft/atlasWidth,sideTop/atlasHeight,
                  sideWidth/atlasWidth,(atlasHeight-sideTop)/atlasHeight);
              else gl.uniform4f(uniform.atlasRegion,0,0,1,navHeight/atlasHeight);
              gl.uniform2f(uniform.size,panel.width,panel.height);
              gl.uniformMatrix4fv(uniform.model,false,panel.matrix);
              gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
            }
          }
          if (spinner) {
            gl.uniform1f(uniform.phase, spinner.phase);
            gl.uniform2f(uniform.size, spinner.size, spinner.size);
            gl.uniformMatrix4fv(uniform.model, false, spinner.model);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
          if (inputs?.visible) {
            try {
              if (sub.depthStencilTexture)
                gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,sub.depthStencilTexture,0);
              else gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
              gl.enable(gl.DEPTH_TEST);
              gl.clear(gl.DEPTH_BUFFER_BIT);
              gl.enable(gl.BLEND);
              gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
              inputs.draw(views[i]);
              if (detailed) check(gl,'Input models');
            } finally {
              gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,null);
              gl.colorMask(true,true,true,true);
              gl.depthFunc(gl.LESS);
              gl.disable(gl.DEPTH_TEST);
              gl.disable(gl.BLEND);
              gl.bindVertexArray(null);
              gl.useProgram(shader);
            }
          }
        } else {
          gl.bindTexture(gl.TEXTURE_2D, textures[i]);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        if (detailed) check(gl, eye + ' draw');
      }
    } finally {
      attach(null);
      if (views) gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    const code = gl.getError();
    if (code) {
      verified.delete(label);
      check(gl, inputs?.visible ? 'Input overlay pass' : label + ' pass', code);
    }
    verified.add(label);
  }
  gl.useProgram(shader);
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
    if (depth) gl.deleteRenderbuffer(depth);
    gl.useProgram(null);
    gl.deleteProgram(shader);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(ui);
  }
  return {
    photo(subs, ports, textures, size, capacity) {
      gl.uniform1i(uniform.overlay, 0);
      const sx = size ? size.width / capacity.width : 1;
      const sy = size ? size.height / capacity.height : 1;
      gl.uniform2f(uniform.region, sx, sy);
      const inset = sx < 1 || sy < 1;
      if (inset) for (let i = 0; i < 2; i++) {
        const v = ports[i], p = insetPorts[i];
        p.width = Math.round(v.width * sx);
        p.height = Math.round(v.height * sy);
        p.x = v.x + Math.floor((v.width-p.width)/2);
        p.y = v.y + Math.floor((v.height-p.height)/2);
      }
      pass(subs, inset ? insetPorts : ports, textures, null, null, 0, null, inset);
    },
    controls(views, subs, panels, hit, opacity, info, spinner, inputs) {
      if (inputs) prepareDepth(subs);
      // Pointer motion is shader-only. Navigation uploads the counter and at
      // most two changed tiles, using the existing controls texture.
      if (opacity && (!last || info.dm !== last.dm || info.cursor !== last.cursor ||
          info.message !== last.message)) {
        paintPanel(ctx, info);
        gl.bindTexture(gl.TEXTURE_2D, ui);
        if (!last) updateRect(0,0,ctx.canvas.width,ctx.canvas.height);
        else {
          if (info.message !== last.message) updateRect(0,170,atlasWidth,52);
          if (info.dm !== last.dm) updateRect(sideLeft,sideTop,sideWidth,180);
          if (info.cursor !== last.cursor) {
            updateRect(491,56,368,78);
            for (const b of panels[0].buttons) {
              if (selected(b,info.cursor) !== selected(b,last.cursor))
                updateRect(Math.round(atlasWidth/2 + b.x*density)-59,
                  Math.round(navHeight/2 - b.y*density)-59,118,118);
            }
          }
        }
        check(gl, 'Panel upload');
        last = info;
      }
      gl.uniform1i(uniform.overlay, 1);
      gl.uniform1f(uniform.opacity, opacity);
      pass(subs,null,null,views,panels,opacity,spinner,false,inputs,hit);
    },
    destroy,
  };
}
