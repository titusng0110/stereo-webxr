// Playwright serializes this function into the test page. These test doubles
// use WebGL 2 textures, with a one-frame delay for render-state activation.
export async function exerciseSession(stressCount = 0) {
  const { run } = await import('./xr.js');
  const { Album } = await import('./album.js');
  const album = new Album();
  const largeInput = document.querySelector('#large');
  await album.add([...(largeInput ?? document.querySelector('#test')).files]);
  const gl = document.createElement('canvas').getContext('webgl2');
  let uploads = 0, copies = 0, creates = 0, releases = 0, errors = [], exit;
  const check = (ok, text) => { if (!ok) throw Error(text+' '+JSON.stringify({errors,exit,creates,releases,uploads})); };
  let panelUploads = 0, viewReads = 0, faults = 0;
  const upload = gl.texSubImage2D.bind(gl);
  gl.texSubImage2D = (...args) => {
    if ([1350,630,368,118].includes(args[4])) {
      check(args[8] instanceof Uint8Array, 'Expected raw panel pixels');
      if (++panelUploads === 1 && !stressCount) {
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
    constructor({x=0,y=0,z=0}={}, {y:q=0,w=1}={}) {
      const c = 1-2*q*q, s = 2*q*w;
      this.matrix = new Float32Array([c,0,-s,0,0,1,0,0,s,0,c,0,x,y,z,1]);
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
  const projection = identity.matrix.slice();
  projection[0] = projection[5] = .55;
  projection[10] = .1;
  const views = [false,true].map(right=>({right, eye:right?'right':'left', projectionMatrix:projection,transform:{inverse:identity}}));
  let head = null;
  // Independent reference rays for a square photo at the captured heading.
  function aim(panel,x,y,d=3.6,origin=0) {
    const side=panel==='side';
    const angle=Math.atan2(2.5,d)+4*Math.PI/180+Math.atan2(side ? .238 : .204,1.7);
    x*=17/15; y*=17/15;
    const s=Math.sin(angle), c=Math.cos(angle);
    const dx=side?1.7*s+x*c:x,dy=side?y:-1.7*s+y*c,dz=side?-1.7*c+x*s:-1.7*c-y*s;
    const length=Math.hypot(dx,dy,dz);
    const ray=new XRRigidTransform({x:origin});
    ray.range=length;
    ray.matrix.set([-dx/length,-dy/length,-dz/length],8);
    return ray;
  }
  let ray = aim('side',.14,.055);
  const frame = {
    getViewerPose:()=>head && {views, transform:head},
    getPose:space=>({transform:space===source.gripSpace && space ? space : ray}),
  };
  const tick = () => {
    if (session.pending) { session.renderState=session.pending; session.pending=null; }
    const before = viewReads;
    session.cb(0,frame);
    check(viewReads-before===(head?2:0),'Projection acquired more than once');
  };
  async function until(predicate) {
    for(let i=0;i<600 && !predicate();i++) {
      await new Promise(r=>setTimeout(r,10));
      tick();
      check(!exit,'Unexpected exit');
    }
    check(predicate(),'Timed out');
  }
  let stale;

  const bad = { name:'bad.jpg',readBlob:async()=>new Blob(['corrupt']) };
  const canvas = new OffscreenCanvas(128,64); canvas.getContext('2d'); const blob = await canvas.convertToBlob({type:'image/jpeg'});
  const mock = (file, name) => ({
    name, bytes:file.size, prefix:n=>file.slice(0,n).arrayBuffer(),
    readInto:async out=>out.set(new Uint8Array(await file.arrayBuffer())),
  });
  const other = mock(blob,'another.jpg');
  const slow = {...other,name:'slow.jpg',readInto:(_,signal)=> new Promise(resolve=>{stale={resolve,signal};})};
  const broken = mock(await bad.readBlob(),bad.name);
  const items = [album.items[0],broken,album.items[1],other,slow];
  let low = largeInput?.dataset.low==='yes';
  const start = index => run(session,gl,items,index,(i,reason)=>{exit={i,reason};},e=>errors.push(e),
    low);
  if (stressCount) {
    const live = {}, peak = {};
    let allocations=0, warmAllocations=0, outputAllocs=0, wasmPeak=0, inputPeak=0;
    for (const type of ['Texture','Program','Framebuffer','Buffer','VertexArray','Renderbuffer']) {
      const create = gl['create'+type].bind(gl), remove = gl['delete'+type].bind(gl);
      live[type] = peak[type] = 0;
      gl['create'+type] = (...args) => {
        if (type==='Texture') allocations++;
        peak[type] = Math.max(peak[type], ++live[type]);
        return create(...args);
      };
      gl['delete'+type] = resource => { live[type]--; remove(resource); };
    }
    let outputBytes=0, delivered = 0, workers = 0, lastBuffer, decoderCount = 0, maxDecoders = 0;
    const Worker = window.Worker;
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        if (options?.name!=='stereo-jpeg') return;
        this.decoder = true;
        workers++;
        maxDecoders = Math.max(maxDecoders, ++decoderCount);
        this.addEventListener('message', ({data}) => {
          if(data.ready) {
            outputBytes=data.outputBytes;
            outputAllocs++;
            warmAllocations=allocations;
            return;
          }
          if(data.error) throw Error(data.error);
          check(data.reusedPixels && data.pixels.byteLength===outputBytes,'Buffer changed');
          if(wasmPeak && delivered && !low) check(data.wasmBytes===wasmPeak,'WASM growth');
          wasmPeak = Math.max(wasmPeak,data.wasmBytes);
          inputPeak = Math.max(inputPeak,data.input?.byteLength || 0);
          lastBuffer = data.pixels;
          delivered++;
        });
      }
      terminate() {
        if (this.decoder) decoderCount--;
        super.terminate();
      }
    };
    const large = new OffscreenCanvas(4096,1025);
    large.getContext('2d').fillRect(0,0,4096,1025);
    const big = await large.convertToBlob({type:'image/jpeg'});
    const group = [album.items[0],album.items[1],other,other];
    items.length=0;
    if (largeInput) {
      check(album.items.length===31,'Expected a 31-entry ZIP');
      items.push(...album.items);
    } else for (let i=0;i<20;i++) items.push(i===19 ? mock(big,'big.jpg') : group[i%4]);
    source.gripSpace=new XRRigidTransform({x:.2,y:-.3,z:-.4});
    source.gamepad.buttons[4]={pressed:false};
    head = identity;
    await start(0);
    for (let i=0;i<stressCount;i++) {
      if (i) next();
      await until(()=>delivered===i+1 && lastBuffer?.byteLength===0);
      tick(); tick();
      check(live.Texture===9 && live.Program===2 && live.Framebuffer===1 &&
        live.Buffer===8 && live.VertexArray===4 && live.Renderbuffer===1,
        'Unexpected steady state at '+i+' '+JSON.stringify(live));
      check(decoderCount<=1 && creates-releases===1,'Worker or layer retained');
      check(allocations===warmAllocations && creates===1,'New GPU allocation while browsing');
      if(largeInput) {
        const layer = session.renderState.layers[0];
        if(largeInput.dataset.low==='yes') check(layer.viewPixelWidth<=2048,'Low memory cap');
        else check(layer.viewPixelWidth===4000,'Native photo size');
      }
    }
    await session.end();
    const summary = {delivered,workers,creates,releases,peak,live,maxDecoders,outputAllocs,
      wasmPeak,inputPeak,allocations,warmAllocations,outputBytes};
    check(decoderCount===0 && Object.values(live).every(n=>n===0) && releases===2,'Exit cleanup');
    check(workers===1 && outputAllocs===1,'Expected one session workspace');
    if (largeInput && !low) {
      check(outputBytes===8000*3000*4,'Native CPU allocation');
      check(inputPeak===Math.max(...items.map(item=>item.bytes)),'JPEG capacity rounded up');
      // Reuse the very same album and GL context, as when changing the
      // checkbox after Exit VR. A new worker and smaller buffers are required.
      exit=null;
      low=true;
      await start(0);
      await until(()=>delivered===stressCount+1 && lastBuffer?.byteLength===0);
      const layer=session.renderState.layers[0];
      check(layer.viewPixelWidth===2048 && layer.viewPixelHeight===2048,'GPU did not shrink');
      check(outputBytes===4096*2048*4 && workers===2,'CPU did not shrink');
      summary.reentryBytes=outputBytes;
      await session.end();
    }
    window.Worker = Worker;
    check(decoderCount===0 && Object.values(live).every(n=>n===0) && releases===creates*2,'Resources left on exit');
    check(peak.Texture<=9 && maxDecoders===1 && !errors.length,'Resource peak');
    await album.dispose();
    return summary;
  }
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
    // Orthographic test projection of the right and bottom panels.
    gl.readPixels(offset+220,134,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]>200,'Missing panel pixels');
    gl.readPixels(offset+220,122,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]>200,'Missing Exit VR button');
    gl.readPixels(offset+128,38,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]>200,'Missing navigation panel');
    gl.readPixels(offset+128,80,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]===0,'Gap above navigation panel is blocked');
    gl.readPixels(offset+180,128,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]===0,'Gap left of settings panel is blocked');
    gl.readPixels(offset+128,138,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]>190,'Missing loading spinner above center');
    gl.readPixels(offset+12,12,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    check(rgba[3]===0,'Overlay hides the photograph');
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  await until(()=>uploads===2);
  const first = session.renderState.layers[0];
  // The first JPEG fills half the workspace in each dimension. Measure
  // the alpha bounds of the actual photo rather than assuming a full quad.
  gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,first.colorTexture,0);
  const width=first.viewPixelWidth, height=first.viewPixelHeight;
  const photo = new Uint8Array(width*height*4);
  for (let eye=0;eye<2;eye++) {
    gl.readPixels(eye*width,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,photo);
    let right=0,bottom=0;
    for (let y=0;y<height;y++) for(let x=0;x<width;x++) {
      if (photo[(y*width+x)*4+3]) {
        right=Math.max(right,first.width*(2*(x+1)/width-1));
        bottom=Math.max(bottom,first.height*(1-2*y/height));
      }
    }
    check(right===2.5 && bottom===2.5,'Unexpected visible half-extents in eye '+eye);
  }
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,
    session.renderState.layers.at(-1).colorTexture,0);
  const cleared = new Uint8Array(4);
  gl.readPixels(128,138,1,1,gl.RGBA,gl.UNSIGNED_BYTE,cleared);
  check(cleared[3]===0,'Spinner still present after commit');
  gl.deleteFramebuffer(fbo);
  check(panelUploads>=1 && gl.getError()===gl.NO_ERROR,'Panel upload and XR boundary recovery');
  check(first.transform.position.z===-3.6,'Initial transform');
  head = new XRRigidTransform({x:1});
  session.dispatchEvent(Object.assign(new Event('select'),{inputSource:source,frame}));
  tick();
  check(first.transform.position.z===-3.8 && first.transform.position.x===0 && creates===1 && uploads===2,'Distance reused layer');
  head = new XRRigidTransform({x:1.6,z:-1.4});
  tick();
  check(Math.abs(first.transform.position.x-.6)<1e-5 && Math.abs(first.transform.position.z+4.2)<1e-5,
    'Translation did not stop at box boundary');
  head = new XRRigidTransform({x:1});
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
  next();
  await until(()=>uploads===6);
  check(session.renderState.layers[0]===first && creates===1 && releases===0,'Fixed layer reuse');
  next();
  check(stale && !stale.signal.aborted,'Started pending load');
  ray = aim('side',0,-.055,3.8,1);
  tick();
  session.dispatchEvent(Object.assign(new Event('select'),{inputSource:source,frame}));
  check(exit?.reason==='','Exit VR did not return to the album');
  check(exit.i===4 && stale.signal.aborted && releases===2,'Clean end');
  stale.resolve(blob);
  exit=null;
  shrink=true;
  await start(3);
  await until(()=>uploads===8);
  shrink=false;
  tick();
  check(session.renderState.layers[0].viewPixelWidth===64,'Reentry');
  check(session.renderState.layers[0].transform.position.z===-3.6,'Reentry distance');
  gl.canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true}));
  check(exit.reason.includes('context lost') && releases===4,'Context loss cleanup');
  exit=null;
  await start(4);
  faults=9; // Two panels + spinner each frame.
  tick(); tick(); tick();
  check(exit?.reason.includes('Controls left draw — INVALID_ENUM (1280)'),'Persistent GL errors must remain visible');
  stale.resolve(blob);

  // Use distinct read counters to verify exactly one load per pinch and
  // direct jumps without decoding intermediate photos.
  const reads = [];
  items.length=0;
  for(let i=1;i<=40;i++) items.push({...other,name:i+'.jpg',readInto: async out=>{reads.push(i); await other.readInto(out);}});
  // The browser-supplied ray always misses the navigation panel. Neither
  // hand should ever use it, even for a target on the right.
  ray=aim('side',0,-.055);
  const left = {hand:new Map(),handedness:'left',targetRayMode:'tracked-pointer',profiles:['generic-hand-select']};
  const right = {...left,hand:new Map(),handedness:'right',gamepad:{buttons:[{pressed:false}]}};
  frame.getJointPose=space=>space.pose;
  function resetHand(hand) {
    for(const space of hand.hand.values()) space.pose=null;
  }
  function pointHand(hand,panel,x,y,distance) {
    // Construct a full hand with a palm frame along the test target and
    // solve for the wrist location. The native target ray stays on Exit VR.
    const goal=aim(panel,x,y,distance), sign=hand===left?-1:1;
    const d=[8,9,10].map(i=>-goal.matrix[i]);
    const len=Math.hypot(d[0],d[2]);
    const r=[-d[0]*d[1]/len,len,-d[2]*d[1]/len];
    const palm=[sign*d[2]/len,0,-sign*d[0]/len];
    const offset=(p,a,b=0,c=0)=>p.map((v,i)=>v+a*d[i]+b*r[i]+c*palm[i]);
    const shoulder=[sign*.1,-.1,0];
    const wristOffset=offset([0,0,0],0,.0425,-.0652);
    const aimOffset=offset([0,0,0],.100,.040,.068);
    const t=.21;
    const wrist=d.map((v,i)=>(t*v*goal.range+(1-t)*(.532*shoulder[i]+.468*wristOffset[i])-aimOffset[i])/(1-(1-t)*.468));
    const index=offset(wrist,.084,.024);
    function setJoint(name,[x,y,z]) {
      if (!hand.hand.has(name)) hand.hand.set(name,{});
      hand.hand.get(name).pose={transform:new XRRigidTransform({x,y,z})};
    }
    setJoint('wrist',wrist);
    setJoint('middle-finger-phalanx-proximal',offset(wrist,.085));
    setJoint('pinky-finger-phalanx-proximal',offset(wrist,.084,-.042));
    setJoint('index-finger-phalanx-proximal',index);
    setJoint('index-finger-phalanx-intermediate',offset(index,.04));
    setJoint('index-finger-phalanx-distal',offset(index,.063));
    setJoint('index-finger-tip',offset(index,.08));
    setJoint('thumb-tip',offset(index,.025,0,.045));
    return () => {
      setJoint('index-finger-phalanx-distal',offset(index,.046,0,.025));
      setJoint('index-finger-tip',offset(index,.042,0,.042));
    };
  }
  const fire = (name,inputSource) => session.dispatchEvent(Object.assign(new Event(name),{inputSource,frame}));
  function pinch(hand,x,y,panel='nav',distance=3.6) {
    const curl=pointHand(hand,panel,x,y,distance);
    tick();
    curl();
    tick(); // The fingertips meet before the browser confirms a pinch.
    fire('selectstart',hand);
    const count=reads.length;
    pointHand(hand,'side',0,-.055,distance); // Release drift must not hit Exit VR.
    for(let i=0;i<4;i++) tick();
    check(reads.length===count,'Held pinch repeated');
    fire('select',hand);
    fire('selectend',hand);
    resetHand(hand);
    if (!exit) tick();
  }
  const navigate = async (hand,x,y,number) => {
    const before=uploads;
    pinch(hand,x,y);
    await until(()=>uploads===before+2);
    check(reads.at(-1)===number,'Unexpected navigation target '+reads);
  };
  session.inputSources=[left,right];
  head=identity;
  exit=null;
  const before=uploads;
  await start(0);
  await until(()=>uploads===before+2);
  pointHand(left,'nav',.273,.117,3.6);
  tick();
  fire('selectstart',left);
  resetHand(left);
  tick();
  fire('select',left);
  fire('selectend',left);
  check(reads.length===1 && !exit,'Lost tracking committed a stale click');
  right.gamepad.buttons[4]={pressed:true};
  await navigate(left,-.273,.117,40);
  await navigate(right,.273,.117,1);
  await navigate(right,.2975,-.016,17);
  await navigate(left,.273,.117,18);
  await navigate(right,.3825,-.106,39);
  check(reads.join(',')==='1,40,1,17,18,39','Duplicate or indirect loads');
  pinch(left,-.14,.055,'side');
  check(session.renderState.layers[0].transform.position.z===-3.4,'Pinch distance');
  pinch(right,0,-.055,'side',3.4);
  check(exit?.i===38 && !exit.reason,'Pinch exit');

  exit=null;
  items.length=15;
  await start(0);
  await until(()=>uploads===before+14);
  const loaded=reads.length;
  pinch(left,.3825,-.106);
  check(reads.length===loaded && !exit,'Disabled tile selected');
  session.inputSources=[source];
  ray=aim('nav',-.0425,-.106);
  fire('select',source);
  await until(()=>uploads===before+16);
  check(reads.at(-1)===15,'Controller jump');
  ray=aim('nav',.273,.117);
  fire('select',source);
  await until(()=>uploads===before+18);
  check(reads.at(-1)===1,'Controller wrap');
  await session.end();
  await album.dispose();
  return {uploads,copies,creates,releases};
}
