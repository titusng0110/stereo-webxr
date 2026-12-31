import { Playlist, releaseZipWorkers } from './album.js';
import { capture, createPanels, handRay, intersect, loadingIndicator, lookingAtPanel, photoCenter, positionPanels, photoHalfExtents, stepDistance } from './geometry.js';
import { PhotoDecoder, inspectAlbum, sessionPlan, textureLimits } from './decode.js';
import { beginUpload, createPhotoSlots, quadSubImage, renderer, viewports, xrBoundary } from './gl.js';
import { inputVisuals } from './inputs.js';

const hand = source => !!source.hand || source.profiles?.some(p => /^(generic-hand|oculus-hand|meta-hand)/.test(p));
export const touch = source => source.targetRayMode === 'tracked-pointer' && !hand(source) &&
  source.profiles.some(p => /^(meta-quest-touch-plus(-v2)?|meta-quest-touch-pro|oculus-touch(-v[23])?)$/.test(p));
const hint = 'Point and pinch or use the trigger  ·  A next  ·  B previous';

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

export async function run(session, gl, items, initial, onExit, report, lowMemory = false, timing = {}) {
  let space, binding, overlay, draw, anchor, current, candidate;
  let layer, plan, pool, front = -1, ready = false;
  const startup = new AbortController();
  const subs = [{viewport:{}},{viewport:{}}], portScratch = [{},{}], projectionSubs = [];
  let spinner, frameId, lastDimensions;
  let inputs;
  let dm = 36, lastActive = performance.now(), until = 0, message = '';
  let ended = false, closing = false, reason = '', failures = 0, inactive = 0;
  const buttons = new Buttons();
  const panels = createPanels(items.length);
  const photo = {};
  const placeholder = photoHalfExtents(2,1);
  let moved = true;
  const pinches = new Map();
  const handRays = {
    left: { matrix: new Float32Array(16) },
    right: { matrix: new Float32Array(16) },
  };
  const afterXR = xrBoundary(gl);
  const events = new AbortController();
  const listen = (target, event, handler) => target.addEventListener(event, handler, { signal: events.signal });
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
  const decoder = new PhotoDecoder();
  const limits = textureLimits(gl);
  const list = new Playlist(items,initial,(item,signal)=>decoder.load(item,signal,timing),failed,image=>{
    image.task = null;
    decoder.recycle(image);
  });
  const active = target => session.renderState.layers?.includes(target);
  const transform = () => new XRRigidTransform(photo, anchor.orientation);
  function updateWorld(eye) {
    const {x,z} = photo;
    photoCenter(anchor,eye,dm/10,photo);
    if (!moved && x === photo.x && z === photo.z) return;
    moved = false;
    // The photo and spinner move together when the user exceeds the box.
    const {position,size} = loadingIndicator(anchor,dm/10,photo);
    spinner = {model:new XRRigidTransform(position,anchor.orientation).matrix,size,phase:0};
    if (layer) layer.transform = transform();
  }
  function request(delta) {
    if (!ready) return;
    candidate = null;
    list.move(delta);
  }

  async function inspect() {
    try {
      timing.inspectStart=performance.now();
      const plans=await timing.headers;
      startup.signal.throwIfAborted();
      if (plans?.count===items.length && plans.hardware[0]===limits[0] && plans.hardware[1]===limits[1]) {
        plan=lowMemory ? plans.low : plans.normal;
      } else {
        await inspectAlbum(items, startup.signal, (i,n) => {
          if (i === 1 || i % 20 === 0) notify('Checking photos · ' + i + ' / ' + n, 60000);
        });
        startup.signal.throwIfAborted();
        plan=sessionPlan(items,limits,lowMemory);
      }
      timing.scanned=performance.now();
    } catch (error) {
      if (!startup.signal.aborted) close('Album setup failed — '+error.message);
    }
  }

  function createLayer() {
    // The only resolution retries happen at entry, before browsing starts.
    for (let i=0;i<3;i++) {
      const {width,height} = plan.capacity;
      try {
        layer = binding.createQuadLayer({
          space, transform:transform(), layout:'stereo-left-right',
          textureType:'texture', isStatic:false, width:1, height:1,
          viewPixelWidth:width/2, viewPixelHeight:height,
        });
        if (layer.layout !== 'stereo-left-right') throw Error('Stereo quad layout unavailable');
        afterXR('quad creation');
        session.updateRenderState({layers:[layer,overlay]});
        return;
      } catch (error) {
        destroy(layer);
        layer = null;
        if (error.name !== 'OperationError' || i===2) throw error;
        plan = sessionPlan(items,[Math.floor(width*.75), Math.floor(height*.75)],lowMemory);
      }
    }
  }

  async function prepare() {
    try {
      await decoder.prepare(plan,startup.signal);
      if (startup.signal.aborted) return;
      timing.ready=performance.now();
      ready = true;
      notify(hint,5500);
      list.request();
    } catch (error) {
      if (!startup.signal.aborted) close('Decoder setup failed — '+error.message);
    }
  }

  function upload() {
    const image = list.pending;
    const back = front===0 ? 1 : 0;
    try {
      image.task ??= beginUpload(gl,image,plan.capacity,pool.slots[back],!current);
      const pair = image.task.step();
      if (!pair) return;
      const { size, w, h, decoded } = image;
      const visible = photoHalfExtents(w,h);
      // Only the compositor quad includes the unused texture margins.
      const quadWidth = visible.halfWidth * (plan.capacity.width / size.width);
      const quadHeight = visible.halfHeight * (plan.capacity.height / size.height);
      candidate = { ...pair, size, visible, quadWidth, quadHeight, w, h, decoded, back };
    } catch (error) {
      failed(error);
    }
    image.task = null;
    list.pending = null;
    decoder.recycle(image);
  }

  function present(frame) {
    if (!plan) return;
    if (!layer) { createLayer(); return; }
    if (!active(layer)) return;
    if (pool && !ready) return;
    if (list.pending) upload();
    const image = candidate ?? current;
    if (pool && !image) return;
    quadSubImage(binding,layer,frame,'left',subs[0]);
    quadSubImage(binding,layer,frame,'right',subs[1]);
    afterXR('quad subimages');
    const ports = viewports(subs[0],subs[1],plan.capacity,layer,portScratch);
    const actualWidth = 2*ports[0].width, actualHeight = ports[0].height;
    if (!pool) {
      if (actualWidth < plan.capacity.width || actualHeight < plan.capacity.height)
        plan = sessionPlan(items,[Math.min(limits[0],actualWidth),Math.min(limits[1],actualHeight)],lowMemory);
      pool = createPhotoSlots(gl,plan.capacity,plan.mips,items.length===1?1:2);
      prepare();
      return;
    }
    if (actualWidth < plan.capacity.width || actualHeight < plan.capacity.height)
      throw Error('XR viewport changed. Re-enter VR to resize the workspace.');
    const { size } = image;
    draw.photo(subs,ports,image.textures,size,plan.capacity);
    if (!candidate) return;
    layer.width = image.quadWidth;
    layer.height = image.quadHeight;
    current = candidate;
    timing.shown ??= performance.now();
    front = image.back;
    candidate = null;
    list.committed = list.cursor;
    if (image.fallback) notify('Mipmaps unavailable');
    else if (!lowMemory && !same(image.decoded,size)) notify('Device limit · '+format(size));
    else if (message !== hint) until = 0;
    const dimensions = [image.w+'×'+image.h,format(image.decoded),format(size),format(ports[0])].join(' / ');
    if (dimensions !== lastDimensions) console.debug('Original / decoded / uploaded / per eye',dimensions);
    lastDimensions = dimensions;
  }

  function controllerPointer(frame, source) {
    if (!anchor || !touch(source)) return null;
    const pose = frame.getPose(source.targetRaySpace, space);
    return pose && intersect(panels, pose.transform, dm);
  }
  function handPointer(frame, source) {
    const ray = handRays[source.handedness];
    const distal = source.hand?.get?.('index-finger-phalanx-distal');
    const tip = source.hand?.get?.('index-finger-tip');
    const basePose = distal && frame.getJointPose?.(distal,space);
    const tipPose = tip && frame.getJointPose?.(tip,space);
    if (!ray || !basePose || !tipPose || !handRay(ray.matrix,basePose.transform.matrix,tipPose.transform.matrix)) {
      if (pinches.has(source)) pinches.set(source,null);
      return null;
    }
    ray.source=source;
    ray.hit=pinches.has(source) ? pinches.get(source) : intersect(panels,ray,dm);
    return ray.hit;
  }
  // Lock the exact hover that was drawn. Input event frames cannot be
  // used to obtain a new viewer pose. Only a completed select activates it.
  function pinchStart({ inputSource }) {
    if (!hand(inputSource)) return;
    const ray=handRays[inputSource.handedness];
    pinches.set(inputSource,ray?.source===inputSource ? ray.hit : null);
  }
  function resetInput() {
    pinches.clear();
    handRays.left.source=handRays.right.source=null;
    buttons.reset();
  }
  function select({ frame, inputSource }) {
    if (closing || ended) return;
    const hit = hand(inputSource) ? pinches.get(inputSource) : controllerPointer(frame, inputSource);
    pinches.delete(inputSource);
    const button = hit?.button;
    if (!button) return;
    lastActive = performance.now();
    switch (button.action) {
      case 'exit': return close('');
      case 'previous': return request(-1);
      case 'next': return request(1);
      case 'jump':
        if (button.index !== list.cursor) request(button.index - list.cursor);
        return;
      case 'nearer':
      case 'farther':
        dm = stepDistance(dm, button.action === 'nearer' ? -1 : 1);
        moved = true;
    }
  }
  function render(frame) {
    const pose = frame.getViewerPose(space);
    if (!pose) return;
    if (!active(overlay) || (layer && !active(layer))) {
      if (++inactive > 90) throw Error('XR layer activation timed out');
      if (!active(overlay)) return;
    } else inactive = 0;
    if (!anchor) {
      anchor = capture(pose.transform);
      moved = true;
    }
    const eye = pose.transform.matrix;
    updateWorld(eye);
    const sources = session.inputSources;
    const delta = buttons.poll(sources);
    if (delta && items.length > 1) request(delta);
    // Acquire each projection view only once, before any app drawing.
    for (let i=0;i<pose.views.length;i++)
      projectionSubs[i] = binding.getViewSubImage(overlay,pose.views[i]);
    afterXR('projection subimages');
    present(frame);
    // The visible photo can be much smaller than the reusable quad.
    // Reposition only after a replacement has actually reached the screen.
    positionPanels(panels,anchor,eye,photo,current?.visible ?? placeholder);
    let hit, aimed;
    handRays.left.source=handRays.right.source=null;
    for (const source of sources) {
      const pinching = pinches.has(source);
      const point = hand(source) ? handPointer(frame,source) : controllerPointer(frame,source);
      if (!hit || (point?.button && (pinching || (!hit.button && !pinches.has(aimed))))) {
        hit = point;
        aimed = source;
      }
    }
    const now = performance.now();
    if (inputs) {
      try { inputs.update(frame,space,sources,now,aimed,hit,hit?.panel.matrix,pinches,handRays); }
      catch (error) { disableModels(error); }
    }
    if (hit || delta || lookingAtPanel(panels[0],pose.transform) || lookingAtPanel(panels[1],pose.transform)) lastActive = now;
    const loading = !ready || list.running || list.pending || candidate;
    spinner.phase = (now % 950) / 950;
    draw.controls(pose.views, projectionSubs, panels, hit,
      now < until ? 1 : Math.max(0, Math.min(1, 1 - (now-lastActive-2200)/900)), {
        dm, panels, cursor: list.cursor, total: items.length,
        message: now < until ? message : '',
      }, loading ? spinner : null, inputs);
  }

  function disableModels(error) {
    inputs?.destroy();
    inputs = null;
    if (!startup.signal.aborted) {
      console.warn('Input models unavailable',error.message);
      notify('Models unavailable · Pointing still works');
    }
  }

  function cleanup() {
    if (ended) return;
    ended = true;
    if (frameId !== undefined) session.cancelAnimationFrame?.(frameId);
    list.stop();
    startup.abort();
    decoder.reset();
    void releaseZipWorkers();
    events.abort();
    resetInput();
    pool?.destroy();
    destroy(layer);
    destroy(overlay);
    current = candidate = overlay = layer = pool = plan = null;
    inputs?.destroy();
    inputs = null;
    draw?.destroy();
    draw = binding = null;
    onExit(list.cursor, reason);
  }
  function close(detail) {
    if (closing || ended) return;
    closing = true;
    reason = detail;
    startup.abort();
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
      if (inputs && error.message.startsWith('Input ')) {
        disableModels(error);
        return;
      }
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
    session.updateRenderState({layers:[overlay]});
    listen(space,'reset', () => { anchor = null; resetInput(); });
    listen(session,'selectstart', pinchStart);
    listen(session,'select', select);
    listen(session,'selectend', ({inputSource}) => pinches.delete(inputSource));
    listen(session,'visibilitychange', resetInput);
    listen(session,'inputsourceschange', resetInput);
    // Start concurrently. Missing assets must never prevent viewing photos.
    inputVisuals(gl,startup.signal).then(models=>{
      if (startup.signal.aborted) models.destroy();
      else inputs = models;
    }).catch(disableModels);
    inspect();
    frameId = session.requestAnimationFrame(loop);
  } catch (error) { close('Cannot start WebXR layers — ' + error.message); }
}
