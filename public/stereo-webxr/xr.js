import { Playlist } from './album.js';
import { capture, center, fit, intersect, loadingIndicator, lookingAtPanel, panelPose, screenSize, stepDistance, workspaceSize } from './geometry.js';
import { PhotoDecoder } from './decode.js';
import { beginUpload, quadSubImage, renderer, viewports, xrBoundary } from './gl.js';

export const touch = source => source.targetRayMode === 'tracked-pointer' &&
  source.profiles.some(p => /^(meta-quest-touch-plus|meta-quest-touch-pro|oculus-touch(-v[23])?)$/.test(p));

export class Buttons {
  reset() { this.source = null; this.a = this.b = false; }
  poll(sources) {
    let right;
    for (const source of sources) {
      if (source.handedness === 'right' && touch(source)) { right = source; break; }
    }
    const changed = right !== this.source;
    this.source = right;
    const buttons = right?.gamepad?.buttons;
    const a = !!buttons?.[4]?.pressed, b = !!buttons?.[5]?.pressed;
    const delta = a && !this.a ? 1 : b && !this.b ? -1 : 0;
    this.a = a;
    this.b = b;
    // Held buttons on connection, resume or re-entry are not fresh presses.
    return changed ? 0 : delta;
  }
}

const same = (a,b) => a.width === b.width && a.height === b.height;
const format = s => s.width + '×' + s.height;
const destroy = layer => { try { layer?.destroy(); } catch { /* already invalid on session end */ } };

export async function run(session, gl, items, initial, onExit, report, lowMemory = false) {
  let space, binding, overlay, draw, anchor, controls, panelMatrix, current, candidate;
  let spare;
  const subs = [{viewport:{}},{viewport:{}}], portScratch = [{},{}], projectionSubs = [];
  let spinner, frameId, lastDimensions;
  let dm = 38, lastActive = performance.now(), until = 0, message = '';
  let ended = false, closing = false, reason = '', failures = 0, inactive = 0;
  let limits, retries, quality, projectionSize;
  const buttons = new Buttons();
  const afterXR = xrBoundary(gl);
  const retired = new Set();
  const events = new AbortController();
  const listen = (target, event, handler) => target.addEventListener(event, handler, { signal: events.signal });
  const release = image => image?.textures.forEach(t => gl.deleteTexture(t));
  function notify(text, duration = 4000) {
    message = text;
    lastActive = performance.now();
    until = lastActive + duration;
  }
  function failed(error) {
    const detail = items[list.cursor].name + ' — ' + error.message;
    report(detail);
    notify(detail.length > 70 ? '…' + detail.slice(-69) : detail, 6000);
  }
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const decoder = new PhotoDecoder();
  // Two slots alternate between display and upload. Never write to the
  // displayed pair, even if the user cancels a partly uploaded replacement.
  function park(pair) {
    if (!pair) return;
    if (ended || closing) return release(pair);
    release(spare);
    const { textures, capacity, mips } = pair;
    spare = { textures, capacity, mips };
  }
  function releasePixels(image) {
    if (image.task) park(image.task.take());
    image.task = null;
    decoder.recycle(image);
  }
  const list = new Playlist(items, initial, (item, signal) => decoder.load(item, signal, limits), failed, releasePixels);
  const active = layer => session.renderState.layers?.includes(layer);
  const submit = layer => session.updateRenderState({ layers: layer ? [layer, overlay] : [overlay] });
  const transform = () => new XRRigidTransform(center(anchor, dm/10), anchor.orientation);
  function reposition() {
    const { position, size } = loadingIndicator(anchor, dm/10);
    spinner = { model: new XRRigidTransform(position, anchor.orientation).matrix, size, phase: 0 };
    if (current) current.layer.transform = transform();
    if (candidate) candidate.layer.transform = transform();
  }
  function discard() {
    if (!candidate) return;
    park(candidate);
    if (candidate.layer !== current?.layer) {
      submit(current?.layer);
      retired.add(candidate.layer);
    }
    candidate = null;
  }
  function request(delta = 0) {
    discard();
    limits = [Math.min(max,viewport[0],lowMemory ? 4096 : max),
              Math.min(max,viewport[1],lowMemory ? 2048 : max)];
    retries = 0;
    quality = '';
    if (delta) list.move(delta);
    else list.request();
  }

  function smaller(size) {
    if (size.width < 4) return null;
    return fit(size, Math.floor(size.width*.75), size.height);
  }

  function retry(size, why, target) {
    if (retries++ >= 2 || !target || target.width < 2 || same(size, target)) {
      failed(Error(why));
      return;
    }
    limits = [target.width, target.height];
    quality = why;
    notify(why + ' · Retrying at ' + format(target));
    list.request();
  }

  function allocate(image) {
    const { size, w, h, decoded } = image;
    if (image.reduced) quality = 'Decoder memory limit';
    if (!same(decoded, size) && !quality && !lowMemory)
      quality = decoded.width > max || decoded.height > max ? 'Texture limit' : 'Viewport limit';

    if (!image.task) {
      const capacity = retries ? size : workspaceSize(current?.capacity, size);
      image.task = beginUpload(gl, image, capacity, spare);
      spare = null;
    }
    let pair;
    try { pair = image.task.step(); }
    catch (error) {
      image.task = null;
      if (error.code && error.code !== gl.OUT_OF_MEMORY) throw error;
      return retry(size, 'GPU memory limit', smaller(size));
    }
    if (!pair) return;
    image.task = null;
    const { capacity } = pair;
    const metrics = screenSize(w,h);
    // Empty margins belong to the scratch target only. Compensate for them
    // in world space so smaller images retain their exact physical size.
    metrics.width *= capacity.width / size.width;
    metrics.height *= capacity.height / size.height;
    let layer;
    try {
      if (current && same(current.capacity, capacity)) layer = current.layer;
      else {
        layer = binding.createQuadLayer({
          space, transform: transform(), ...metrics, layout: 'stereo-left-right',
          textureType: 'texture', isStatic: false,
          viewPixelWidth: capacity.width/2, viewPixelHeight: capacity.height,
        });
        if (layer.layout !== 'stereo-left-right') throw Error('Stereo quad layout unavailable');
        afterXR('quad creation');
        submit(layer);
      }
      candidate = { ...pair, layer, size, metrics, w, h, decoded };
    } catch (error) {
      release(pair);
      destroy(layer);
      if (error.name !== 'OperationError') throw error;
      let target = projectionSize && fit(size, ...projectionSize);
      if (!target || same(target,size)) target = smaller(size);
      retry(size, 'XR allocation limit', target);
    }
  }

  function present(frame) {
    // Keep refreshing the last good dynamic quad while its replacement
    // waits for the runtime to activate the next render state.
    const image = candidate && active(candidate.layer) ? candidate : current;
    if (!image || !active(image.layer)) return;
    const { layer, size, capacity, metrics } = image;
    quadSubImage(binding, layer, frame, 'left', subs[0]);
    quadSubImage(binding, layer, frame, 'right', subs[1]);
    afterXR('quad subimages');
    const ports = viewports(subs[0], subs[1], capacity, layer, portScratch);
    if (2*ports[0].width < capacity.width || ports[0].height < capacity.height) {
      if (!candidate) throw Error('XR viewport changed');
      discard();
      return retry(size, 'Runtime resolution limit', fit(size, 2*ports[0].width, ports[0].height));
    }
    draw.photo(subs, ports, image.textures, size, capacity);
    if (image !== candidate) return;
    layer.width = metrics.width;
    layer.height = metrics.height;
    park(current);
    if (current && current.layer !== layer) retired.add(current.layer);
    current = candidate;
    candidate = null;
    list.committed = list.cursor;
    const notes = [];
    if (quality) notes.push(quality + ' · ' + format(size));
    if (image.fallback) notes.push('Mipmaps unavailable');
    if (notes.length) notify(notes.join(' · '));
    else if (message !== 'A next · B previous') until = 0;
    const dimensions = [image.w + '×' + image.h, format(image.decoded), format(size), format(ports[0])].join(' / ');
    if (dimensions !== lastDimensions)
      console.debug('Original / decoded / uploaded / per eye', dimensions);
    lastDimensions = dimensions;
  }

  function pointer(frame, source) {
    if (!anchor || !touch(source)) return null;
    const pose = frame.getPose(source.targetRaySpace, space);
    return pose && intersect(controls, pose.transform);
  }
  function select({ frame, inputSource }) {
    const hit = pointer(frame, inputSource);
    if (!hit?.action || closing || ended) return;
    if (hit.action === 'exit') return close('');
    const next = stepDistance(dm, hit.action);
    if (dm !== next) { dm = next; reposition(); }
    lastActive = performance.now();
  }
  function render(frame) {
    const pose = frame.getViewerPose(space);
    if (!pose) return;
    if (!active(overlay) || (candidate && !active(candidate.layer))) {
      if (++inactive > 90) throw Error('XR layer activation timed out');
      if (!active(overlay)) return;
    } else inactive = 0;
    if (!anchor) {
      anchor = capture(pose.transform);
      controls = panelPose(anchor);
      panelMatrix = new XRRigidTransform(controls.position, controls.orientation).matrix;
      reposition();
    }
    for (const layer of retired) {
      if (!active(layer)) { destroy(layer); retired.delete(layer); }
    }
    const sources = session.inputSources;
    const delta = buttons.poll(sources);
    if (delta && items.length > 1) request(delta);
    let hit;
    for (const source of sources) {
      const point = pointer(frame,source);
      if (!hit || point?.action) hit = point;
      if (hit?.action) break;
    }
    const now = performance.now();
    if (hit || delta || lookingAtPanel(controls, pose.transform)) lastActive = now;
    // Acquire each projection view only once, before any app drawing.
    for (let i=0;i<pose.views.length;i++)
      projectionSubs[i] = binding.getViewSubImage(overlay,pose.views[i]);
    afterXR('projection subimages');
    if (!projectionSize && projectionSubs.length >= 2) {
      const ports = projectionSubs.map(sub => sub.viewport);
      projectionSize = [2*Math.min(...ports.map(v => v.width)), Math.min(...ports.map(v => v.height))];
    }
    if (list.pending) {
      allocate(list.pending);
      if (list.pending && !list.pending.task) {
        releasePixels(list.pending);
        list.pending = null;
      }
    }
    present(frame);
    const loading = list.running || list.pending || candidate;
    spinner.phase = (now % 950) / 950;
    draw.controls(pose.views, projectionSubs, panelMatrix, hit,
      now < until ? 1 : Math.max(0, Math.min(1, 1 - (now-lastActive-2200)/900)), {
        dm, hover: hit?.action, count: (list.cursor+1) + ' / ' + items.length,
        message: now < until ? message : '',
      }, loading ? spinner : null);
  }

  function cleanup() {
    if (ended) return;
    ended = true;
    if (frameId !== undefined) session.cancelAnimationFrame?.(frameId);
    list.stop();
    decoder.reset();
    events.abort();
    buttons.reset();
    release(candidate);
    release(current);
    release(spare);
    spare = null;
    for (const layer of new Set([...retired, current?.layer, candidate?.layer, overlay])) destroy(layer);
    retired.clear();
    current = candidate = overlay = null;
    draw?.destroy();
    draw = binding = null;
    onExit(list.cursor, reason);
  }
  function close(detail) {
    if (closing || ended) return;
    closing = true;
    reason = detail;
    list.stop();
    session.end().catch(cleanup);
  }
  function loop(_, frame) {
    if (closing || ended) return;
    frameId = session.requestAnimationFrame(loop);
    try {
      render(frame);
      failures = 0;
    } catch (error) {
      // A transient failure can occur before the first JPEG has decoded.
      if (++failures >= 3 || gl.isContextLost() || error.code === gl.OUT_OF_MEMORY)
        close('XR rendering failed — ' + error.message);
    } finally {
      // Keep the slots but never retain an XR-owned texture across frames.
      subs[0].colorTexture = subs[1].colorTexture = null;
      projectionSubs.length = 0;
    }
  }

  listen(session,'end',cleanup);
  listen(gl.canvas,'webglcontextlost', event => {
    event.preventDefault();
    close('Graphics context lost. Enter VR again after recovery.');
  });
  try {
    if (!globalThis.XRWebGLBinding || session.maxRenderLayers < 2)
      throw Error('Two WebXR layers are required');
    space = await session.requestReferenceSpace('local-floor').catch(() => session.requestReferenceSpace('local'));
    if (ended || closing) return;
    binding = new XRWebGLBinding(session, gl);
    if (!binding.createQuadLayer || !binding.getSubImage || !binding.getViewSubImage)
      throw Error('WebXR stereo layers unavailable');
    afterXR('binding setup');
    draw = renderer(gl);
    // The projection layer contains only controls. Leave photo resolution intact.
    overlay = binding.createProjectionLayer({ textureType: 'texture', scaleFactor: .7 });
    afterXR('projection creation');
    overlay.blendTextureSourceAlpha = true;
    submit();
    listen(space,'reset', () => { anchor = null; });
    listen(session,'select', select);
    listen(session,'visibilitychange', () => buttons.reset());
    listen(session,'inputsourceschange', () => buttons.reset());
    notify('A next · B previous', 5500);
    request();
    frameId = session.requestAnimationFrame(loop);
  } catch (error) { close('Cannot start WebXR layers — ' + error.message); }
}
