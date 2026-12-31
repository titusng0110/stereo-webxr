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

export function screenSize(w, h) {
  const aspect = w / (2 * h);
  const height = Math.min(2.5, 2.5 * 3.2 / 2.1 / aspect);
  return { width: height * aspect, height };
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

export const panel = {
  width: .62, height: .26, offset: .085, side: .075,
  exitY: -.09, exitWidth: .14, exitHeight: .06,
};

// Rotate about the captured eye position. The panel faces the viewer and
// stays fixed in the room until recentering, independently of the photo.
export function panelPose(anchor) {
  const yaw = Math.atan2(-anchor.fx, -anchor.fz) - 50 * Math.PI / 180;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  return {
    position: center({ position: anchor.position, fx, fz }, .9),
    fx, fz,
    orientation: { x: 0, y: Math.sin(yaw/2), z: 0, w: Math.cos(yaw/2) },
  };
}

export function lookingAtPanel({ position: p }, { matrix: m }) {
  const x = p.x - m[12], y = p.y - m[13], z = p.z - m[14];
  return -(x*m[8] + y*m[9] + z*m[10]) > .96 * Math.hypot(x,y,z);
}

// Grow the current allocation only when the active image no longer fits.
// Don't combine opposite aspect ratios into a workspace over the pixel cap.
export function workspaceSize(previous, size, budget = cap) {
  if (!previous) return size;
  if (previous.width >= size.width && previous.height >= size.height) return previous;
  const width = Math.max(previous.width, size.width);
  const height = Math.max(previous.height, size.height);
  return width * height <= budget ? { width, height } : size;
}

// Stay just in front of the photo with a constant apparent size at 1–8 m.
export function loadingIndicator(anchor, distance) {
  const depth = distance * .98;
  return { position: center(anchor, depth, -.04 * depth), size: .072 * depth };
}

export function intersect({ position: p, fx, fz }, { matrix: m }) {
  const forward = -fx*m[8] - fz*m[10];
  if (forward < 1e-5) return null;
  const t = ((p.x-m[12])*fx + (p.z-m[14])*fz) / forward;
  if (t <= 0) return null;
  const x = -(m[12]-p.x-t*m[8])*fz + (m[14]-p.z-t*m[10])*fx;
  const y = m[13]-p.y-t*m[9];
  if (Math.abs(x) > panel.width/2 || Math.abs(y) > panel.height/2) return null;
  const hit = Math.abs(Math.abs(x)-panel.offset) <= panel.side/2 && Math.abs(y) <= panel.side/2;
  const exit = Math.abs(x) <= panel.exitWidth/2 && Math.abs(y-panel.exitY) <= panel.exitHeight/2;
  return { x, y, action: exit ? 'exit' : hit ? Math.sign(x) : 0 };
}
