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
  const upload = gl.texSubImage2D.bind(gl);
  gl.texSubImage2D = (...args) => { uploads++; upload(...args); };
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
    createProjectionLayer() { return target(512,256); }
    createQuadLayer(init) {
      creates++;
      return Object.assign(target(init.viewPixelWidth*(shrink?1:2),init.viewPixelHeight/(shrink?2:1)),init);
    }
    getViewSubImage(layer,view) { return layer.sub(view.right); }
    getSubImage(layer,frame,eye) {
      check(session.renderState.layers.includes(layer),'Used inactive layer');
      copies++;
      return layer.sub(eye==='right');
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
  const views = [true,false].map(right=>({right, projectionMatrix:identity.matrix,transform:{inverse:identity}}));
  let head = null;
  const frame = {
    getViewerPose:()=>head && {views, transform:head},
    getPose:()=>({transform:new XRRigidTransform({x:.085,y:-.28})}),
  };
  const tick = () => {
    if (session.pending) { session.renderState=session.pending; session.pending=null; }
    session.cb(0,frame);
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
  await until(()=>copies>0);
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
  await album.dispose();
  return {uploads,copies,creates,releases};
}
