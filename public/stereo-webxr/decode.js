import { decodeSize, fit, minificationPolicy } from './geometry.js';

function upright(view) {
  const little = view.getUint16(0) === 0x4949;
  const short = p => view.getUint16(p, little);
  if ((!little && short(0) !== 0x4d4d) || short(2) !== 42) throw Error('Invalid EXIF header');
  const start = view.getUint32(4, little);
  const count = short(start);
  for (let i = 0; i < count; i++) {
    const p = start + 2 + i*12;
    if (short(p) === 0x112 && (short(p+2) !== 3 || view.getUint32(p+4, little) !== 1 || short(p+8) !== 1))
      throw Error('Export upright with EXIF orientation 1');
  }
}

export function inspectJPEG(buffer) {
  const data = new DataView(buffer);
  const invalid = () => { throw Error('Invalid JPEG header'); };
  if (buffer.byteLength < 4 || data.getUint16(0) !== 0xffd8) invalid();
  let w, h;
  for (let p = 2; p + 3 < buffer.byteLength;) {
    if (data.getUint8(p++) !== 255) invalid();
    while (data.getUint8(p) === 255) p++;
    const marker = data.getUint8(p++);
    const length = data.getUint16(p);
    if (length < 2 || p + length > buffer.byteLength) invalid();
    if (marker === 0xe1 && length >= 8 && data.getUint32(p+2) === 0x45786966 && !data.getUint16(p+6))
      upright(new DataView(buffer, p+8, length-8));
    if ([0xc0, 0xc1, 0xc2, 0xc9, 0xca].includes(marker)) {
      if (length < 8 || w) invalid();
      h = data.getUint16(p+3);
      w = data.getUint16(p+5);
    }
    if (marker === 0xda) {
      if (w === undefined) invalid();
      return { w, h, decoded: decodeSize(w,h), policy: minificationPolicy(w,h) };
    }
    p += length;
  }
  invalid();
}

// No filesystem, environment, or network access from the WASM module.
export function decode(buffer, module, limits) {
  const original = inspectJPEG(buffer);
  const { w, h, decoded } = original;
  const size = fit(decoded, ...limits);
  try {
    return { ...original, size, pixels: scan(buffer, module, w, h, size) };
  } catch (error) {
    if (size.width < 4 || !(error instanceof RangeError)) throw error;
    // Retry once in a fresh WASM instance, filtering the original rows.
    const target = fit(size, Math.floor(size.width * .75), size.height);
    return { ...original, reduced: true, size: target, pixels: scan(buffer, module, w, h, target) };
  }
}

function scan(buffer, module, w, h, size) {
  const fail = code => {
    if (code === 2) throw RangeError('Decoder memory limit');
    throw Error('Damaged or unsupported JPEG');
  };
  const noop = () => 0;
  const { exports: lib } = new WebAssembly.Instance(module, {
    env: { fail },
    wasi_snapshot_preview1: {
      environ_get: noop, environ_sizes_get: noop, fd_close: noop,
      fd_seek: noop, fd_write: noop, proc_exit: fail,
    },
  });
  lib._initialize();
  const src = lib.malloc(buffer.byteLength);
  if (!src) fail(2);
  new Uint8Array(lib.memory.buffer, src, buffer.byteLength).set(new Uint8Array(buffer));
  const ptr = lib.decode(src, buffer.byteLength, w, h, size.width, size.height);
  if (!ptr) fail(1);
  const pixels = lib.memory.buffer.slice(ptr, ptr + size.width * size.height * 4);
  if (pixels.byteLength !== size.width * size.height * 4) fail(1);
  return pixels;
}

let compiled;
export async function loadPhoto(item, signal, limits) {
  const blob = await item.readBlob(signal);
  signal.throwIfAborted();
  compiled ??= WebAssembly.compileStreaming(fetch(new URL('./vendor/jpeg.wasm', import.meta.url)))
    .catch(e => { compiled = null; throw e; });
  const module = await compiled;
  signal.throwIfAborted();
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  let abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort);
      worker.onerror = event => reject(Error(event.message || 'Decoder unavailable'));
      worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data);
      worker.postMessage({ blob, module, limits });
    });
  } finally {
    signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}
