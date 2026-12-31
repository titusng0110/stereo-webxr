// Playwright serializes this function into the test page. These test doubles
// use WebGL 2 textures, with a one-frame delay for render-state activation.
export async function exerciseSession() {
  const { run } = await import('./xr.js');
  const { Album } = await import('./album.js');
  const album = new Album();
  await album.add([...document.querySelector('#test').files]);
  const gl = document.createElement('canvas').getContext('webgl2');
  let uploads = 0, copies = 0, creates = 0, releases = 0, errors = [], exit;
  const check = (ok, text) => { if (!ok) throw Error(text+' '+JSON.stringify({errors,exit,creates,releases,uploads})); };
  let panelUploads = 0, viewReads = 0, faults = 0;
  const upload = gl.texSubImage2D.bind(gl);
  gl.texSubImage2D = (...args) => {
    if (args[4] === 1240) {
      check(args[8] instanceof Uint8Array, 'Expected raw panel pixels');
      if (++panelUploads === 1) {
        gl.enable(0xffff); // Fail the very first panel upload with 1280.
        return;
      }
    } else uploads++;
    upload(...args);
  };
  const draw = gl.drawArrays.bind(gl);
  gl.drawArrays = (...args) => {
    if (faults > 0) {
      faults--;
      gl.enable(0xffff); // INVALID_ENUM from an application operation
    } else draw(...args);
  };
  const target = (width,height) => {
    const colorTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,colorTexture);
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,width,height);
    return {
      colorTexture,
      destroy() { gl.deleteTexture(colorTexture); releases++; },
      sub(right) { return {colorTexture,viewport:{x:right?width/2:0,y:0,width:width/2,height}}; },
    };
  };
  window.XRRigidTransform = class {
    constructor({x=0,y=0,z=0}={}) {
      this.matrix = new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1]);
      this.position = {x,y,z};
    }
  };
  let shrink = false;
  window.XRWebGLBinding = class {
    createProjectionLayer(options) {
      check(options.textureType==='texture' && options.depthFormat===undefined,'Projection defaults');
      gl.enable(0xffff); // A pending error before the first application upload.
      return target(512,256);
    }
    createQuadLayer(init) {
      creates++;
      return Object.assign(target(init.viewPixelWidth*(shrink?1:2),init.viewPixelHeight/(shrink?2:1)),init);
    }
    getViewSubImage(layer,view) {
      viewReads++;
      if (view.right && viewReads<=4) gl.enable(0xffff);
      return layer.sub(view.right);
    }
    getSubImage(layer,frame,eye) {
      check(session.renderState.layers.includes(layer),'Used inactive layer');
      copies++;
      if (copies===1) gl.enable(0xffff);
      // Both eye calls report the left rectangle. Only the attachment
      // advertises the packed size, including when the runtime shrinks it.
      const sub = layer.sub(false);
      return {...sub,colorTextureWidth:2*sub.viewport.width,colorTextureHeight:sub.viewport.height};
    }
  };
  const space = new EventTarget();
  const source = {handedness:'right',profiles:['meta-quest-touch-plus'],targetRayMode:'tracked-pointer',gamepad:{buttons:[]}};
  const session = Object.assign(new EventTarget(), {
    requestReferenceSpace: async () => space, inputSources:[source], renderState:{layers:[]},
    updateRenderState(state) { this.pending=state; },
    requestAnimationFrame(cb) { this.cb=cb; },
    async end() { this.dispatchEvent(new Event('end')); },
  });
  const identity = new XRRigidTransform();
  const views = [false,true].map(right=>({right, eye:right?'right':'left', projectionMatrix:identity.matrix,transform:{inverse:identity}}));
  let head = null;
  const frame = {
    getViewerPose:()=>head && {views, transform:head},
    getPose:()=>({transform:new XRRigidTransform({x:.085,y:-.28})}),
  };
  const tick = () => {
    if (session.pending) { session.renderState=session.pending; session.pending=null; }
    const before = viewReads;
    session.cb(0,frame);
    check(viewReads-before===(head?2:0),'Projection acquired more than once');
  };
  async function until(predicate) {
    for(let i=0;i<200 && !predicate();i++) {
      await new Promise(r=>setTimeout(r,10));
      tick();
      check(!exit,'Unexpected exit');
    }
    check(predicate(),'Timed out');
  }
  let stale;
  const slow = { name:'slow.jpg',readBlob:signal=> new Promise(resolve=>{stale={resolve,signal};}) };
  const bad = { name:'bad.jpg',readBlob:async()=>new Blob(['corrupt']) };
  const canvas = new OffscreenCanvas(128,64); canvas.getContext('2d'); const blob = await canvas.convertToBlob({type:'image/jpeg'});
  const other = {name:'another.jpg',readBlob:async()=>blob};
  const items = [album.items[0],bad,album.items[1],other,slow];
  const start = index => run(session,gl,items,index,(i,reason)=>{exit={i,reason};},e=>errors.push(e));
  await start(0);
  tick();
  check(!creates,'Allocated before pose');
  head = identity;
  tick();
  check(!exit && panelUploads===1,'Premature exit on transient panel upload error');
  faults=1;
  tick();
  check(!exit && faults===0 && panelUploads===2,'Missing upload retry or premature exit on first draw');
  tick();
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D,
    session.renderState.layers.at(-1).colorTexture, 0);
  for (const offset of [0,256]) {
    const rgba = new Uint8Array(4);
    // Identity view/projection maps the panel center to (128,92).
    gl.readPixels(offset+128,92,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]>200,'Missing panel pixels');
    gl.readPixels(offset+12,12,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]===0,'Overlay hides the photograph');
  }
  gl.deleteFramebuffer(fbo);
  await until(()=>copies>0);
  check(panelUploads>=1 && gl.getError()===gl.NO_ERROR,'Panel upload and XR boundary recovery');
  const first = session.renderState.layers[0];
  check(first.transform.position.z===-3,'Initial transform');
  head = new XRRigidTransform({x:1});
  session.dispatchEvent(Object.assign(new Event('select'),{inputSource:source,frame}));
  tick();
  check(first.transform.position.z===-3.2 && first.transform.position.x===0 && creates===1 && uploads===2,'Distance reused layer');
  space.dispatchEvent(new Event('reset'));
  tick();
  check(first.transform.position.x===1,'Reset');
  source.gamepad.buttons[4]={pressed:true};
  await until(()=>errors.length>0);
  tick();
  check(errors.length===1 && errors[0].includes('bad.jpg') && uploads===2,'Hold A and skip invalid');
  function next() {
    source.gamepad.buttons[4].pressed=false;tick();
    source.gamepad.buttons[4].pressed=true;tick();
  }
  next();
  await until(()=>uploads===4);
  check(creates===1,'Equal resolution layer reuse');
  shrink=true;
  next();
  await until(()=>creates===2);
  tick();
  shrink=false;
  await until(()=>uploads===8);
  tick();
  check(session.renderState.layers[0]===first && releases===1,'Smaller runtime retry');
  next();
  check(stale && !stale.signal.aborted,'Started pending load');
  await session.end();
  check(exit.i===4 && stale.signal.aborted && releases===3,'Clean end');
  stale.resolve(blob);
  exit=null;
  await start(3);
  await until(()=>uploads===10);
  tick();
  check(session.renderState.layers[0].viewPixelWidth===64,'Reentry');
  gl.canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true}));
  check(exit.reason.includes('context lost') && releases===5,'Context loss cleanup');
  exit=null;
  await start(4);
  faults=3;
  tick(); tick(); tick();
  check(exit?.reason.includes('Controls left draw — INVALID_ENUM (1280)'),'Persistent GL errors must remain visible');
  stale.resolve(blob);
  await album.dispose();
  return {uploads,copies,creates,releases};
}
