import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { capture, center, decodeSize, fit, intersect, loadingIndicator, lookingAtPanel, panelButtons, panelPose, minificationPolicy, screenSize, stepDistance } from '../public/stereo-webxr/geometry.js';
import { createScratch, decode, inspectJPEG, sessionPlan } from '../public/stereo-webxr/decode.js';
import { beginUpload, quadSubImage, upload, viewports, xrBoundary } from '../public/stereo-webxr/gl.js';
import { Buttons } from '../public/stereo-webxr/xr.js';
import { photo } from './fixtures.js';

const module = new WebAssembly.Module(readFileSync('public/stereo-webxr/vendor/jpeg.wasm'));
const native = [65536,65536];
const size = (width,height) => ({width,height});
const near = (a,b) => assert.ok(Math.abs(a-b)<.0005);
test('physical screen contains arbitrary full-eye aspect ratios', () => {
  assert.deepEqual(screenSize(6000,3000),size(2.5,2.5));
  near(screenSize(8000,3000).width,3.333);
  near(screenSize(7680,2160).width,3.810);
  near(screenSize(7680,2160).height,2.143);
  assert.deepEqual(screenSize(1600,1600),size(1.25,2.5));
});

test('GPU combines maximum axes while CPU uses the largest fitted count, per session', () => {
  const photo = (w,h,bytes)=>({header:{decoded:decodeSize(w,h),w,h,coeffBytes:0,policy:minificationPolicy(w,h)},bytes});
  const items=[photo(8000,2000,3900000),photo(4000,4000,5000000),photo(5000,3500,4200000)];
  const full=sessionPlan(items,native);
  assert.deepEqual(full.capacity,size(8000,4000));
  assert.equal(full.outputBytes,5000*3500*4);
  assert.equal(full.inputBytes,5000000);
  const low=sessionPlan(items,native,true);
  assert.deepEqual(low.capacity,size(4096,2048));
  assert.equal(low.outputBytes,4096*2048*4);
  assert.ok(low.outputBytes < full.outputBytes);
  assert.deepEqual(sessionPlan(items,native),full);
  const tiny=sessionPlan([photo(64,32,2387)],native,true);
  assert.deepEqual(tiny.capacity,size(64,32));
  assert.equal(tiny.outputBytes,8192);
  const wide=sessionPlan([photo(8000,1500,600000)],native,true);
  assert.deepEqual(wide.capacity,size(4096,1500));
  assert.equal(wide.outputBytes,4096*1500*4);
  assert.deepEqual(fit(size(8000,1500),...wide.limits),size(4096,768));
  assert.deepEqual(sessionPlan([photo(2000,3000,900000)],native,true).capacity,size(2000,2048));
});

test('bad entropy data cannot tear down the fixed WASM workspace',async()=>{
  const file=await photo('a.jpg',800,450,true);
  const bytes=new Uint8Array(await file.arrayBuffer());
  const plan=sessionPlan([{bytes:bytes.byteLength,header:inspectJPEG(bytes.buffer)}],native);
  const scan=createScratch(module,plan);
  const buffer=new ArrayBuffer(plan.outputBytes);
  const initial=scan(bytes,native,buffer);
  for(let i=0;i<10;i++) {
    assert.throws(()=>scan(bytes.subarray(0,bytes.length-50),native,buffer));
    const result=scan(bytes,native,buffer);
    assert.equal(result.pixels,buffer);
    assert.equal(result.wasmBytes,initial.wasmBytes);
  }
});

test('one WASM arena and one output backing store survive alternating dimensions', async () => {
  const scan = createScratch(module);
  const inputs = await Promise.all([photo('large.jpg',640,330),photo('small.jpg',200,145,true)]
    .map(async file=>new Uint8Array(await file.arrayBuffer())));
  const limits=[480,300];
  const references=inputs.map(input=>new Uint8Array(decode(input.buffer,module,limits).pixels));
  const initial=scan(inputs[0],limits);
  for(let i=0;i<64;i++) {
    const result=scan(inputs[i%2],limits,initial.pixels);
    assert.equal(result.pixels,initial.pixels);
    assert.equal(result.wasmBytes,initial.wasmBytes);
    assert.deepEqual(new Uint8Array(result.pixels,0,references[i%2].length),references[i%2]);
  }
});

test('packed output policy, filter boundary and independent viewport fit', () => {
  for (const h of [3999,4000,4001]) {
    const decoded = decodeSize(12000,h);
    assert.equal(decoded.width%2,0);
    assert.ok(decoded.width*decoded.height <= 48e6);
    if (h<=4000) assert.deepEqual(decoded,size(12000,h));
    assert.equal(minificationPolicy(12000,h).mipmaps,h<=4000);
  }
  assert.deepEqual(decodeSize(16000,6000),size(11312,4242));
  assert.deepEqual(fit(decodeSize(12000,4000),8192,8192),size(8192,2731));
  for (const w of [0,1,3,NaN,Infinity]) assert.throws(()=>decodeSize(w,100));
});

const pose = (x=0,y=1.6,z=0) => ({matrix:[1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1]});
test('stable anchor, vertical fallback, ray hit areas and distance clamps', () => {
  const head = pose(), anchor = capture(head);
  head.matrix[12] = 1;
  assert.deepEqual(center(anchor,3),{x:0,y:1.6,z:-3});
  const controls = panelPose(anchor);
  near(controls.position.x,.9*Math.sin(65*Math.PI/180));
  near(controls.position.y,1.6);
  near(controls.position.z,-.9*Math.cos(65*Math.PI/180));
  assert.equal(intersect(controls,pose()),null);
  assert.equal(lookingAtPanel(controls,pose()),false);
  assert.equal(intersect(controls,pose(0,.82)),null);
  for(const distance of [1,3,8]) {
    const {position,size}=loadingIndicator(anchor,distance);
    assert.ok(position.y>1.6 && position.z>-distance);
    near(size/-position.z,.072);
  }
  const up = pose();
  up.matrix[10] = 0;
  assert.equal(intersect(controls,up),null);
  assert.equal(capture(up).fz,-1);
  assert.equal(stepDistance(39,1),41);
  assert.equal(stepDistance(41,-1),39);
  assert.equal(stepDistance(10,-1),10);
  assert.equal(stepDistance(80,1),80);
});

test('panel faces the anchor 65 degrees to its right, including after a yaw reset', () => {
  for (const start of [0, 90, -120, 170]) {
    function ray(angle, dx=0, dy=0) {
      const r = angle*Math.PI/180, c=Math.cos(r), s=Math.sin(r);
      return {matrix:[c,0,s,0,0,1,0,0,-s,0,c,0,1+c*dx,1.6+dy,-2+s*dx,1]};
    }
    const controls=panelPose(capture(ray(start)));
    const right=start+65;
    assert.ok(lookingAtPanel(controls,ray(right)));
    assert.ok(!lookingAtPanel(controls,ray(start)));
    near(2*Math.atan2(controls.orientation.y,controls.orientation.w)*180/Math.PI,-right);
    const targets = panelButtons(40);
    for (const button of targets) {
      assert.equal(intersect(controls,ray(right,button.x,button.y),targets,38).button,button);
    }
    assert.equal(intersect(controls,ray(right,0,-.05),targets,38).button,null);
    assert.equal(intersect(controls,ray(right+180),targets,38),null);
    assert.equal(intersect(controls,ray(right,.113,.2),targets,80).button,null);
    assert.equal(intersect(controls,ray(right,-.113,.2),targets,10).button,null);
    assert.equal(intersect(controls,ray(right,.115,.087),panelButtons(1),38).button,null);
    assert.equal(intersect(controls,ray(right,.3285,-.091),panelButtons(15),38).button,null);
  }
});

test('twenty square shortcuts in two rows partition every album without gaps', () => {
  for (const total of [0,1,15,20,21,31,40,100,1000,10000]) {
    const grid = panelButtons(total).filter(b=>b.action==='jump');
    assert.equal(grid.length,20);
    assert.equal(new Set(grid.map(b=>b.y)).size,2);
    assert.equal(new Set(grid.map(b=>b.x)).size,10);
    assert.equal(grid.filter(b=>b.disabled).length,Math.max(0,20-total));
    for (const [i,b] of grid.entries()) {
      assert.equal(b.width,b.height);
      if (b.disabled) assert.equal(b.label,'');
      else {
        assert.equal(b.label,String(b.index+1));
        assert.equal(b.index,total<=20?i:Math.floor(i*total/20));
      }
    }
    for (let i=0;i<total;i++) {
      assert.equal(grid.filter(b=>b.index<=i && i<b.end).length,1);
    }
  }
});

test('Touch Plus right only, bounds, edges and reconnection', () => {
  const state = new Buttons();
  const right = { handedness:'right',targetRayMode:'tracked-pointer', profiles:['meta-quest-touch-plus'],gamepad:{buttons:[]} };
  assert.equal(state.poll([right]),0);
  right.gamepad.buttons[4]={pressed:true};
  assert.equal(state.poll([{...right,handedness:'left'}]),0);
  assert.equal(state.poll([right]),0);
  right.gamepad.buttons[4].pressed=false;
  state.poll([right]);
  right.gamepad.buttons[4].pressed=true;
  assert.equal(state.poll([right]),1);
  assert.equal(state.poll([right]),0);
  right.gamepad.buttons[5]={pressed:true};
  assert.equal(state.poll([right]),-1);
  state.poll([]);
  assert.equal(state.poll([right]),0);
});

test('shared packed, adjacent, separate and ambiguous viewports', () => {
  const sub = (x,width=50,colorTexture=1) => ({colorTexture, viewport:{x,y:0,width,height:25}});
  assert.deepEqual(viewports(sub(0,100),sub(0,100),size(100,25)),[sub(0).viewport,sub(50).viewport]);
  assert.equal(viewports(sub(0),sub(50))[1].x,50);
  assert.equal(viewports(sub(0),sub(0,50,2))[1].x,0);
  assert.equal(viewports(sub(0),sub(0),size(100,25))[1].x,50);
  assert.equal(viewports(sub(50),sub(50),size(100,25))[0].x,0);
  assert.throws(()=>viewports(sub(0,31),sub(0,31),size(100,25)),/shared.*L 0,0,31,25.*R 0,0,31,25.*100×25/);
  assert.throws(()=>viewports(sub(0),sub(40)));
});

test('packed attachment dimensions resolve repeated, empty and reduced XR viewports', () => {
  const sub = (width,height) => ({colorTexture:1, colorTextureWidth:80, colorTextureHeight:20,
    viewport:{x:0,y:0,width,height}});
  const expected = [{x:0,y:0,width:40,height:20},{x:40,y:0,width:40,height:20}];
  for (const target of [sub(0,0),sub(40,20),sub(80,20)]) {
    assert.deepEqual(viewports(target,target,size(100,25)),expected);
  }
  const missing = { colorTexture:1, viewport:sub(0,0).viewport };
  assert.deepEqual(viewports(missing,missing,size(100,25),{textureWidth:80,textureHeight:20}),expected);
  assert.throws(()=>viewports(sub(40,20),{...sub(40,20),colorTextureWidth:90},size(100,25)));
  assert.throws(()=>viewports(missing,missing,size(100,25),{textureWidth:81,textureHeight:20}));
});

test('mutable runtime viewports are copied before requesting the other eye', () => {
  const viewport = {x:0,y:0,width:40,height:20};
  const binding = {getSubImage(layer,frame,eye) {
    viewport.x = eye === 'left' ? 0 : 40;
    return {viewport,colorTexture:1,textureWidth:80,textureHeight:20};
  }};
  const subs = ['left','right'].map(eye=>quadSubImage(binding,{},null,eye));
  assert.equal(subs[0].viewport.x,0);
  assert.equal(subs[1].viewport.x,40);
  assert.equal(subs[0].colorTextureWidth,80);
});

test('real decoder rejects odd, truncated, non-JPEG and rotated data', async () => {
  const buffer = await photo().arrayBuffer();
  const rotated = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000','hex');
  const bytes = new Uint8Array(buffer);
  for (const bad of [await photo('odd.jpg',33).arrayBuffer(), buffer.slice(0,-20), new ArrayBuffer(4),
    new Uint8Array([...bytes.slice(0,2), ...rotated, ...bytes.slice(2)]).buffer]) {
    assert.throws(()=>decode(bad,module,native));
  }
});

function reference(input,eye,dx,dy,channel) {
  const sinc = x => x === 0 ? 1 : Math.sin(Math.PI*x)/(Math.PI*x);
  function kernel(i,d) {
    const t = (i+.5)/4-(d+.5);
    return Math.abs(t) < 3 ? sinc(t)*sinc(t/3) : 0;
  }
  let sum = 0, weights = 0;
  for (let y=0;y<32;y++) for (let x=0;x<32;x++) {
    const weight = kernel(x,dx)*kernel(y,dy);
    sum += input[4*(eye*1024+y*32+x)+channel]*weight;
    weights += weight;
  }
  return Math.min(255, Math.max(0, Math.round(sum/weights)));
}
test('independent 2D Lanczos3 oracle, high frequency and solid eye seam', async () => {
  for (const lines of [false,true]) {
    const buffer = await photo('pair.jpg',64,32,lines).arrayBuffer();
    const input = new Uint8Array(decode(buffer,module,native).pixels);
    const output = new Uint8Array(decode(buffer,module,[16,8]).pixels);
    for (let i=0; i<128; i++) {
      const eye = Math.floor(i/64);
      for (let c=0;c<3;c++) {
        const ideal = reference(input,eye,i%8,Math.floor(i%64/8),c);
        assert.ok(Math.abs(ideal-output[i*4+c])<=1);
      }
      if (!lines) assert.ok(output[i*4+(eye?0:2)]<3);
    }
  }
});

test('actual GL upload calls per eye and bilinear retry on mipmap failure', () => {
  for (const h of [3999,4000,4001,4000.5]) {
    const filters=[], levels=[];
    let mip=0, deleted=0, error=0;
    const gl = {LINEAR:1, LINEAR_MIPMAP_LINEAR:2,TEXTURE_MIN_FILTER:3,
      createTexture:()=>({}), bindTexture(){}, pixelStorei(){},texSubImage2D(){},
      texParameteri(_,k,v){if(k===3) filters.push(v);},
      texStorage2D(_,n){levels.push(n);}, isContextLost:()=>false,
      generateMipmap(){mip++; if(h===4000.5) error=1285;},
      deleteTexture(){deleted++;},getError(){const e=error;error=0;return e;}};
    const pair=upload(gl,{size:size(8,4),pixels:new ArrayBuffer(128),policy:minificationPolicy(12000,Math.floor(h))});
    assert.equal(pair.textures.length,2);
    if(h===4000.5) {
      assert.ok(pair.fallback);
      assert.equal(deleted,1);
      assert.deepEqual(filters,[2,1,1]);
    } else {
      assert.equal(mip,h>4000?0:2);
      assert.deepEqual(filters,h>4000?[1,1]:[2,2]);
      assert.deepEqual(levels,h>4000?[1,1]:[3,3]);
    }
  }
});

test('only an isolated XR INVALID_ENUM is recoverable at the runtime boundary', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const queue = [1280,0,1280,0,1282,1280,1285];
  const boundary = xrBoundary({INVALID_ENUM:1280, INVALID_OPERATION:1282, OUT_OF_MEMORY:1285,
    getError: () => queue.shift()});
  boundary('projection');
  boundary('projection');
  assert.equal(warn.mock.callCount(),1);
  assert.throws(()=>boundary('projection'),/INVALID_OPERATION/);
  assert.throws(()=>boundary('projection'),/OUT_OF_MEMORY/);
});

test('incremental uploads stay within budget, preserve all eye rows and clean up on cancel', () => {
  const image = {size:size(4096,1025),pixels:new ArrayBuffer(4096*1025*4),policy:minificationPolicy(4096,1025)};
  const live = new Set();
  let sent=0, offset=0, mips=0;
  const gl = {
    createTexture() { const t = {}; live.add(t); return t; },
    deleteTexture(t) { assert.ok(live.delete(t)); },
    bindTexture(){},pixelStorei(){},texParameteri(){},texStorage2D(){},getError:()=>0,
    generateMipmap(){mips++;},
    texSubImage2D(target,level,x,y,w,h,format,type,data){
      assert.equal(data.byteOffset,offset);
      assert.equal(y,(offset/(w*4))%1025);
      offset += data.byteLength;
      sent += data.byteLength;
      assert.ok(sent<=8*1024*1024);
    },
  };
  const partial = beginUpload(gl,image);
  assert.equal(partial.step(),null);
  assert.equal(live.size,1);
  partial.cancel();
  assert.equal(live.size,0);
  offset=0;
  const full = beginUpload(gl,image);
  let result;
  for (let i=0;i<4;i++) {
    sent=0;
    result=full.step();
    if (result) break;
  }
  assert.equal(result.textures.length,2);
  assert.equal(offset,image.pixels.byteLength);
  assert.equal(mips,2);
});

test('WASM ZIP CRC matches the standard check value and rejects changed JPEG data', async () => {
  const bytes = new Uint8Array(await photo('a.jpg',80,35,true).arrayBuffer());
  const scan = createScratch(module);
  const {crc32} = await import('node:zlib');
  const pad = new Uint8Array(bytes.length+3);
  pad.set(bytes);
  const crc = crc32(bytes);
  assert.doesNotThrow(()=>scan(bytes,native,null,false,crc));
  assert.throws(()=>scan(bytes,native,null,false,crc^1), /checksum mismatch/);
  pad[15]^=1;
  assert.throws(()=>scan(pad.subarray(0,bytes.length),native,null,false,crc),/checksum mismatch/);
  // A matching checksum continues to JPEG header validation.
  for(const length of [8,9,10,11]) {
    const raw = new TextEncoder().encode('123456789AB').subarray(0,length);
    assert.throws(()=>scan(raw,native,null,false,length===9?0xcbf43926:crc32(raw)),/Invalid JPEG/);
  }
});
