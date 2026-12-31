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

export const panel = { width: .80, height: .64, distanceY: .20 };

// Geometry in panel-local metres. The same rectangles drive paint and picks.
export function panelButtons(total) {
  const buttons = [];
  function add(action, label, x, y, width, height, disabled = false) {
    const button = { action, label, x, y, width, height, disabled };
    buttons.push(button);
    return button;
  }
  add('nearer', '−', -.113, panel.distanceY, .072, .072);
  add('farther', '+', .113, panel.distanceY, .072, .072);
  add('previous', '‹  Previous', -.115, .087, .21, .065, total < 2);
  add('next', 'Next  ›', .115, .087, .21, .065, total < 2);
  const start = i => Math.floor(i * Math.max(20, total) / 20);
  for (let i = 0; i < 20; i++) {
    const index = start(i);
    const button = add('jump', index < total ? String(index + 1) : '',
      (i % 10 - 4.5) * .073, i < 10 ? -.018 : -.091, .062, .062, index >= total);
    button.index = index;
    button.end = Math.min(start(i+1), total);
  }
  add('exit', 'Exit VR', 0, -.205, .16, .06);
  return buttons;
}

export function disabled(button, dm) {
  return button.disabled || (button.action === 'nearer' && dm === 10) ||
    (button.action === 'farther' && dm === 80);
}

// Rotate about the captured eye position. The panel faces the viewer and
// stays fixed in the room until recentering, independently of the photo.
export function panelPose(anchor) {
  const yaw = Math.atan2(-anchor.fx, -anchor.fz) - 65 * Math.PI / 180;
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

// Stay just in front of the photo with a constant apparent size at 1–8 m.
export function loadingIndicator(anchor, distance) {
  const depth = distance * .98;
  return { position: center(anchor, depth, -.04 * depth), size: .072 * depth };
}

export function intersect({ position: p, fx, fz }, { matrix: m }, buttons, dm) {
  const forward = -fx*m[8] - fz*m[10];
  if (forward < 1e-5) return null;
  const t = ((p.x-m[12])*fx + (p.z-m[14])*fz) / forward;
  if (t <= 0) return null;
  const x = -(m[12]-p.x-t*m[8])*fz + (m[14]-p.z-t*m[10])*fx;
  const y = m[13]-p.y-t*m[9];
  if (Math.abs(x) > panel.width/2 || Math.abs(y) > panel.height/2) return null;
  for (const button of buttons) {
    if (Math.abs(x-button.x) <= button.width/2 && Math.abs(y-button.y) <= button.height/2)
      return { x, y, button: disabled(button,dm) ? null : button };
  }
  return { x, y, button: null };
}
