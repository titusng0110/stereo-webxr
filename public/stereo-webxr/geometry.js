export const cap = 48_000_000;

export function decodeSize(w, h) {
  if (!Number.isSafeInteger(w * h) || !Number.isInteger(w) || !Number.isInteger(h)
      || w < 2 || w % 2 || h < 1) throw Error('Full SBS requires an even width and positive height');
  if (w * h <= cap) return { width: w, height: h };
  const width = Math.max(2, 2 * Math.floor(w * Math.sqrt(cap / (w * h)) / 2));
  return { width, height: Math.max(1, Math.min(Math.round(h * width / w), Math.floor(cap / width))) };
}

export function fit({ width: w, height: h }, maxWidth, maxHeight) {
  const scale = Math.min(1, maxWidth / w, maxHeight / h);
  const width = 2 * Math.floor(w * scale / 2 + 1e-9);
  if (width < 2 || maxHeight < 1) throw Error('Insufficient texture space');
  return { width, height: Math.max(1, Math.min(maxHeight, Math.round(h * width / w))) };
}

export function minificationPolicy(w, h) {
  const mipmaps = w * h / 2 <= 24_000_000;
  return { mipmaps, minFilter: mipmaps ? 'LINEAR_MIPMAP_LINEAR' : 'LINEAR' };
}

// XRQuadLayer.width and .height are distances from the center to each
// edge, unlike the full dimensions of the two projection-layer panels.
// https://www.w3.org/TR/webxrlayers-1/#xrquadlayer
export function photoHalfExtents(w, h) {
  const aspect = w / (2 * h);
  const halfHeight = Math.min(2.5, 2.5 * 3.2 / 2.1 / aspect);
  return { halfWidth: halfHeight * aspect, halfHeight };
}

export const stepDistance = (dm, direction) => Math.min(80, Math.max(10, dm + direction * 2));

// XRRigidTransform matrices are column-major. Forward is negative local Z.
export function capture({ matrix: m }) {
  let x = -m[8], z = -m[10];
  if (Math.hypot(x, z) < 1e-5) [x, z] = [m[2], -m[0]];
  const length = Math.hypot(x, z);
  const yaw = Math.atan2(-x, -z);
  return {
    position: { x: m[12], y: m[13], z: m[14] },
    fx: x / length, fz: z / length,
    orientation: { x: 0, y: Math.sin(yaw/2), z: 0, w: Math.cos(yaw/2) },
  };
}

export function center({ position, fx, fz }, distance, drop = 0) {
  return { x: position.x + distance * fx, y: position.y - drop, z: position.z + distance * fz };
}

// Keep layout and texture coordinates fixed. Scale the model axes for
// rendering, hit tests and pointer beams without increasing atlas storage.
export const navigation = { width: .90, height: .36 };
export const settings = { width: .42, height: .24 };
export const panelRadius = 1.7;
export const panelGap = 4 * Math.PI / 180;
// Keep 80% of the old size-to-distance ratio at the new radius.
const panelScale = .8 * panelRadius / 1.2;
const inverseScaleSquared = 1 / (panelScale * panelScale);

function makePanel(shape, across) {
  const half = (across ? shape.width : shape.height)*panelScale/2;
  const angle = panelGap + Math.atan2(half,panelRadius);
  return { ...shape, across, buttons:[], matrix:new Float32Array(16),
    cosine:Math.cos(angle), sine:Math.sin(angle) };
}

export function createPanels(total) {
  const nav=makePanel(navigation,false), side=makePanel(settings,true);
  function add(owner,action,label,x,y,width,height,disabled=false) {
    const button={action,label,x,y,width,height,disabled};
    owner.buttons.push(button);
    return button;
  }
  add(nav,'previous','‹  Previous',-.273,.117,.274,.08,total<2);
  add(nav,'next','Next  ›',.273,.117,.274,.08,total<2);
  const start = i => Math.floor(i * Math.max(20,total) / 20);
  for (let i=0;i<20;i++) {
    const index=start(i);
    const button=add(nav,'jump',index<total ? String(index+1) : '',
      (i%10-4.5)*.085, i<10 ? -.016 : -.106, .074,.074,index>=total);
    button.index=index;
    button.end=Math.min(start(i+1),total);
  }
  add(side,'nearer','−',-.14,.055,.086,.086);
  add(side,'farther','+',.14,.055,.086,.086);
  add(side,'exit','Exit VR',0,-.055,.202,.076);
  return [nav,side];
}

export function disabled(button, dm) {
  return button.disabled || (button.action === 'nearer' && dm === 10) ||
    (button.action === 'farther' && dm === 80);
}

// XR owns the physical cameras. Shift the virtual world only by the part
// of the horizontal movement outside the 2 m square. The box axes follow
// the captured heading, never the direction the user turns to look.
export function photoCenter(anchor, eye, distance, out = {}) {
  const {fx,fz,position:p}=anchor;
  const dx=eye[12]-p.x, dz=eye[14]-p.z;
  const right=-fz*dx+fx*dz, forward=fx*dx+fz*dz;
  const excessRight=right-Math.max(-1,Math.min(1,right));
  // At the nearest distance keep the eye in front of the photo plane.
  const excessForward=forward-Math.max(-1,Math.min(1,distance-.1,forward));
  out.x=p.x-fz*excessRight+fx*(distance+excessForward);
  out.y=p.y;
  out.z=p.z+fx*excessRight+fz*(distance+excessForward);
  return out;
}

// Aim at the midpoint of a visible picture edge. Rotate that direction
// outwards within the plane perpendicular to the projected edge. The extra
// half-panel angle puts the near edge at the requested angular gap.
// Columns are scaled right and up, unit normal and center in XR space.
export function positionPanels(panels, anchor, eye, photo, visible) {
  const {fx,fz}=anchor;
  const dx=photo.x-eye[12], dy=photo.y-eye[13], dz=photo.z-eye[14];
  const depth=dx*fx+dz*fz;
  for (const {across, matrix:m, cosine:c, sine:s} of panels) {
    const ox=across ? -fz : 0, oy=across ? 0 : -1, oz=across ? fx : 0;
    const half=across ? visible.halfWidth : visible.halfHeight;
    const ex=dx+ox*half, ey=dy+oy*half, ez=dz+oz*half;
    const el=Math.hypot(ex,ey,ez);
    const along=ex*ox+ey*oy+ez*oz;
    const nl=Math.hypot(depth,along);
    // Unit outward normal of the plane through the eye and this image edge.
    const nx=(depth*ox-along*fx)/nl, ny=depth*oy/nl, nz=(depth*oz-along*fz)/nl;
    m[8]=-(c*ex/el+s*nx);
    m[9]=-(c*ey/el+s*ny);
    m[10]=-(c*ez/el+s*nz);
    const tx=c*nx-s*ex/el, ty=c*ny-s*ey/el, tz=c*nz-s*ez/el;
    if (across) {
      m[0]=tx; m[1]=ty; m[2]=tz;
      m[4]=m[9]*tz-m[10]*ty; m[5]=m[10]*tx-m[8]*tz; m[6]=m[8]*ty-m[9]*tx;
    } else {
      m[4]=-tx; m[5]=-ty; m[6]=-tz;
      m[0]=m[9]*tz-m[10]*ty; m[1]=m[10]*tx-m[8]*tz; m[2]=m[8]*ty-m[9]*tx;
    }
    for (let i=0;i<3;i++) {
      m[i]*=panelScale;
      m[4+i]*=panelScale;
    }
    m[12]=eye[12]-panelRadius*m[8];
    m[13]=eye[13]-panelRadius*m[9];
    m[14]=eye[14]-panelRadius*m[10];
    m[15]=1;
  }
}

export function lookingAtPanel({matrix:p}, {matrix:m}) {
  return p[8]*m[8]+p[9]*m[9]+p[10]*m[10] > .96;
}

// Stay just in front of the photo with a constant apparent size at 1–8 m.
export function loadingIndicator(anchor, distance, photo = center(anchor,distance)) {
  const offset = distance * .02;
  const depth = distance - offset;
  const position = {
    x: photo.x - anchor.fx * offset,
    y: photo.y + .04 * depth,
    z: photo.z - anchor.fz * offset,
  };
  return { position, size: .072 * depth };
}

// A single ray for all hand targets. A virtual pivot just below and to the
// side of the viewer sets the direction, but picking starts at the index
// knuckle. Unlike the fingertip, this joint barely moves during a pinch.
export function handRay(out, eye, knuckle, side) {
  const lateral = side === 'left' ? -.10 : .10;
  const dx = eye[12] + lateral*eye[0] - .14*eye[4] - knuckle[12];
  const dy = eye[13] + lateral*eye[1] - .14*eye[5] - knuckle[13];
  const dz = eye[14] + lateral*eye[2] - .14*eye[6] - knuckle[14];
  const length = Math.hypot(dx,dy,dz);
  if (!Number.isFinite(length) || length < .05) return false;
  // intersect() uses the origin and the negative Z column only.
  out[8]=dx/length; out[9]=dy/length; out[10]=dz/length;
  out[12]=knuckle[12]; out[13]=knuckle[13]; out[14]=knuckle[14];
  return true;
}

export function intersect(panels, {matrix:m}, dm) {
  let hit=null;
  for (const panel of panels) {
    const p=panel.matrix;
    const facing=m[8]*p[8]+m[9]*p[9]+m[10]*p[10];
    if (facing<1e-5) continue;
    const dx=m[12]-p[12], dy=m[13]-p[13], dz=m[14]-p[14];
    const t=(dx*p[8]+dy*p[9]+dz*p[10])/facing;
    if (t<=0 || (hit && t>=hit.t)) continue;
    const a=dx-t*m[8], b=dy-t*m[9], c=dz-t*m[10];
    // Project onto each scaled axis and divide by its squared length.
    const x=(a*p[0]+b*p[1]+c*p[2])*inverseScaleSquared;
    const y=(a*p[4]+b*p[5]+c*p[6])*inverseScaleSquared;
    if (Math.abs(x)>panel.width/2 || Math.abs(y)>panel.height/2) continue;
    hit={panel,x,y,t,button:null};
    for (const button of panel.buttons) {
      if (Math.abs(x-button.x)<=button.width/2 && Math.abs(y-button.y)<=button.height/2) {
        if (!disabled(button,dm)) hit.button=button;
        break;
      }
    }
  }
  return hit;
}
