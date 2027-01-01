import { intersect } from './geometry.js';

// Far-field aim adapted to WebXR joint spaces. See README for the
// Ultraleap wrist/shoulder model, Meta pinch guidance and 1€ filter.
const wristWeight = .532;
const joints = ['wrist','index-finger-phalanx-proximal','middle-finger-phalanx-proximal',
  'pinky-finger-phalanx-proximal','index-finger-phalanx-intermediate',
  'index-finger-phalanx-distal','index-finger-tip','thumb-tip'];

function distance(a,b) {
  return Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
}
function normalize(v) {
  const length=Math.hypot(v[0],v[1],v[2]);
  if (!Number.isFinite(length) || length<.001) return false;
  for (let i=0;i<3;i++) v[i]/=length;
  return true;
}
function alpha(hz,dt) {
  const k=2*Math.PI*hz*dt;
  return k/(1+k);
}

// Filter the two positions, in metres, before forming the direction.
// A low cutoff steadies the pointer at rest. Faster motion raises it.
class Filter {
  raw=new Float32Array(3);
  speed=new Float32Array(3);
  value=new Float32Array(3);
  update(point,dt) {
    const derivative=alpha(1,dt);
    for(let i=0;i<3;i++) {
      if (dt) {
        const velocity=(point[i]-this.raw[i])/dt;
        this.speed[i]+=derivative*(velocity-this.speed[i]);
        this.value[i]+=alpha(5+100*Math.abs(this.speed[i]),dt)*(point[i]-this.value[i]);
      } else {
        this.speed[i]=0;
        this.value[i]=point[i];
      }
      this.raw[i]=point[i];
    }
    return this.value;
  }
}

export class HandAim {
  matrix=new Float32Array(16);
  spaces=new Array(joints.length);
  poses=new Float32Array(16*joints.length);
  points=joints.map((_,i)=>this.poses.subarray(16*i+12,16*i+15));
  forward=new Float32Array(3);
  radial=new Float32Array(3);
  palm=new Float32Array(3);
  origin=new Float32Array(3);
  aim=new Float32Array(3);
  originFilter=new Filter();
  aimFilter=new Filter();

  constructor() { this.reset(); }

  reset() {
    this.source=null;
    this.hit=null;
    this.lastTime=null;
    this.holdUntil=0;
    this.gap=Infinity;
    this.length=0;
    this.spaces.fill(null);
  }

  sample(frame,source,space) {
    if (this.source!==source) {
      this.reset();
      for (let i=0;i<joints.length;i++) {
        const joint=source.hand?.get?.(joints[i]);
        if (!joint) return false;
        this.spaces[i]=joint;
      }
    }
    // Both APIs supply the same joint positions, never different aim rules.
    if (frame.fillPoses) {
      if (!frame.fillPoses(this.spaces,space,this.poses)) return false;
    } else {
      for (let i=0;i<joints.length;i++) {
        const pose=frame.getJointPose?.(this.spaces[i],space);
        if (!pose) return false;
        this.poses.set(pose.transform.matrix,i*16);
      }
    }
    for (const p of this.points) if (!Number.isFinite(p[0]+p[1]+p[2])) return false;
    return true;
  }

  project(eye,side,now) {
    const [wrist,index,middle,pinky,pip,dip,tip]=this.points;
    const {forward,radial,palm,origin,aim,matrix}=this;
    // Derive an orthonormal palm frame in XR world space. Only the rigid
    // base of the hand steers; finger bending cannot rotate this frame.
    for(let i=0;i<3;i++) {
      forward[i]=middle[i]-wrist[i];
      radial[i]=index[i]-pinky[i];
    }
    if (!normalize(forward)) return false;
    const dot=forward[0]*radial[0]+forward[1]*radial[1]+forward[2]*radial[2];
    for(let i=0;i<3;i++) radial[i]-=forward[i]*dot;
    if (!normalize(radial)) return false;
    const sign=side==='left'?-1:1;
    for(let i=0;i<3;i++) {
      const j=(i+1)%3,k=(i+2)%3;
      palm[i]=sign*(radial[j]*forward[k]-radial[k]*forward[j]);
    }
    // Measure once, along the bones, even if acquired with a bent finger.
    if (!this.length) this.length=distance(index,pip)+distance(pip,dip)+distance(dip,tip);
    if (this.length<.025 || this.length>.15) return false;

    // Neck estimate blends local and world down. Horizontal shoulder
    // offsets use yaw only, so looking down doesn't tilt the shoulders.
    const horizontal=Math.hypot(eye[0],eye[2]);
    if (horizontal<.001) return false;
    for(let i=0;i<3;i++) {
      const neck=eye[12+i]-.05*(eye[4+i]+(i===1?1:0));
      const shoulder=neck+(i===1?0:sign*.1*eye[i]/horizontal);
      const wristPoint=wrist[i]+.0425*radial[i]-.0652*palm[i];
      origin[i]=wristWeight*wristPoint+(1-wristWeight)*shoulder;
      aim[i]=index[i]+this.length*(.85*palm[i]+.20*forward[i]+.20*radial[i]);
    }
    const elapsed=(now-this.lastTime)*.001;
    const dt=this.lastTime===null || elapsed<=0 || elapsed>.1 ? 0 : elapsed;
    this.lastTime=now;
    const from=this.originFilter.update(origin,dt);
    const to=this.aimFilter.update(aim,dt);
    const length=distance(from,to);
    if (!Number.isFinite(length) || length<.03) return false;
    for(let i=0;i<3;i++) {
      matrix[12+i]=to[i];
      matrix[8+i]=(from[i]-to[i])/length;
    }
    return true;
  }

  update(frame,source,space,eye,now,panels,dm,pinches) {
    if (!this.sample(frame,source,space) || !this.project(eye,source.handedness,now)) {
      this.reset();
      if (pinches.has(source)) pinches.set(source,null);
      return null;
    }
    this.source=source;
    const gap=distance(this.points[6],this.points[7]);
    // Thumb motion can precede WebXR selectstart. Briefly preserve the
    // visible target during closure, but never synthesize a click from it.
    const threshold=this.length*.60;
    if (pinches.has(source)) {
      this.hit=pinches.get(source);
      this.holdUntil=0;
    } else {
      if (gap>threshold+.008 || now>=this.holdUntil) this.holdUntil=0;
      if (!this.holdUntil && this.hit?.button && gap<=threshold && this.gap>threshold)
        this.holdUntil=now+220;
      if (!this.holdUntil) this.hit=intersect(panels,this,dm);
    }
    this.gap=gap;
    return this.hit;
  }
}
