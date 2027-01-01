import test from 'node:test';
import assert from 'node:assert/strict';
import {HandAim} from '../public/stereo-webxr/hand-aim.js';
import {capture,center,createPanels,photoHalfExtents,positionPanels} from '../public/stereo-webxr/geometry.js';

const eye=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
const panels=createPanels(40), anchor=capture({matrix:eye});
positionPanels(panels,anchor,eye,center(anchor,3.6),photoHalfExtents(6000,3000));

// Synthetic hand, palm facing inward, wrist below the eyes. Positions
// relative to the wrist are in metres. No inverse target calculation.
function fixture(side='right') {
  const sign=side==='right'?1:-1;
  const joints={
    wrist:[0,0,0],
    'index-finger-phalanx-proximal':[0,-.042,-.076],
    'middle-finger-phalanx-proximal':[0,-.060,-.060],
    'pinky-finger-phalanx-proximal':[0,-.089,-.030],
    'index-finger-phalanx-intermediate':[0,-.070,-.104],
    'index-finger-phalanx-distal':[0,-.086,-.120],
    'index-finger-tip':[0,-.098,-.132],
    'thumb-tip':[-.044,-.056,-.090],
  };
  const ray=new HandAim(),pinches=new Map();
  const source={handedness:side,hand:new Map(Object.keys(joints).map(k=>[k,k]))};
  let time=0;
  function sample({dx=0,curl=0,dt=11,missing=false}={}) {
    const frame={fillPoses(spaces,base,out) {
      if (missing) return false;
      spaces.forEach((key,i)=>{
        const [x,y,z]=joints[key];
        const f=key==='index-finger-tip'?curl:key==='index-finger-phalanx-distal'?.5*curl:0;
        out.set([sign*(.26+x+dx-.042*f),-.4+y+.04*f,-.26+z+.04*f],16*i+12);
      });
      return true;
    }};
    return ray.update(frame,source,{},eye,time+=dt,panels,36,pinches);
  }
  return {ray,sample,source,pinches};
}

test('the wrist contributes 53.2% of a lateral hand translation with a fixed shoulder',()=>{
  for (const side of ['left','right']) {
    const {ray,sample}=fixture(side);
    sample();
    const start=ray.origin[0];
    sample({dx:.1});
    const shift=Math.abs(ray.origin[0]-start);
    assert.ok(Math.abs(shift-.0532)<1e-6);
  }
});

test('curling the fingertips alone does not steer the cursor, even after the hold expires',()=>{
  for(const side of ['left','right']) {
    const {ray,sample}=fixture(side);
    const original=sample();
    assert.equal(original.button.action,'jump');
    const start=ray.matrix.slice();
    for(let i=0;i<40;i++) {
      assert.equal(sample({curl:Math.min(1,i/6)}).button,original.button);
      assert.deepEqual(ray.matrix,start);
    }
  }
});

test('early pinch hold protects the last highlight from a neighboring button before selectstart',()=>{
  const {sample,source,pinches}=fixture();
  const aimed=sample();
  assert.equal(aimed.button.label,'11');
  for(let i=0;i<10;i++) assert.equal(sample({dx:.035,curl:1}).button,aimed.button);
  pinches.set(source,aimed);
  for(let i=0;i<40;i++) assert.equal(sample({dx:.035,curl:1}).button,aimed.button);
  pinches.clear();
  assert.equal(sample({dx:.035}).button.label,'13');
});

test('an unconfirmed pinch expires and tracking loss invalidates the selection',()=>{
  const {sample,source,pinches}=fixture();
  const aimed=sample();
  for(let i=0;i<24;i++) sample({dx:.035,curl:1});
  assert.equal(sample({dx:.035,curl:1}).button.label,'13');
  pinches.set(source,aimed);
  assert.equal(sample({missing:true}),null);
  assert.equal(pinches.get(source),null);
  assert.equal(sample(),null);
});

test('adaptive filtering damps small jitter but follows deliberate movement at 72 and 90 Hz',()=>{
  for(const rate of [72,90]) {
    const {sample}=fixture();
    const first=sample();
    let sum=0, raw=0;
    for(let i=0;i<80;i++){
      const dx=i%2?.003:-.003;
      const filtered=sample({dx,dt:1000/rate});
      const unfiltered=fixture().sample({dx});
      assert.equal(filtered.button,first.button);
      sum+=(filtered.x-first.x)**2;
      raw+=(unfiltered.x-first.x)**2;
    }
    assert.ok(Math.sqrt(sum/raw)<.5);
    let frames=0;
    while(frames<15 && sample({dx:.035,dt:1000/rate})?.button?.label!=='13') frames++;
    assert.ok((frames+1)/rate<.12);
  }
});
