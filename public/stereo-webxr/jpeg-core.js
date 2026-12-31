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

export function inspectJPEG(buffer, offset = 0, lengthBytes = buffer.byteLength) {
  const data = new DataView(buffer, offset, lengthBytes);
  const invalid = () => { throw Error('Invalid JPEG header'); };
  if (lengthBytes < 4 || data.getUint16(0) !== 0xffd8) invalid();
  let w, h, components, progressive, coeffBytes = 0;
  for (let p = 2; p + 3 < lengthBytes;) {
    if (data.getUint8(p++) !== 255) invalid();
    while (data.getUint8(p) === 255) p++;
    const marker = data.getUint8(p++);
    const length = data.getUint16(p);
    if (length < 2) invalid();
    if (p + length > lengthBytes) throw Error('Incomplete JPEG header');
    if (marker === 0xe1 && length >= 8 && data.getUint32(p+2) === 0x45786966 && !data.getUint16(p+6))
      upright(new DataView(buffer, offset+p+8, length-8));
    if ([0xc0, 0xc1, 0xc2, 0xc9, 0xca].includes(marker)) {
      if (length < 8 || w) invalid();
      h = data.getUint16(p+3);
      w = data.getUint16(p+5);
      components = data.getUint8(p+7);
      if (!components || components>4 || length !== 8+components*3) invalid();
      progressive = marker === 0xc2 || marker === 0xca;
      let mx=1,my=1,blocks=0;
      for(let i=0;i<components;i++) {
        const sample = data.getUint8(p+9+i*3);
        const x=sample>>4, y=sample&15;
        if(!x || !y || x>4 || y>4) invalid();
        mx=Math.max(mx,x);
        my=Math.max(my,y);
        blocks+=x*y;
      }
      coeffBytes=Math.ceil(w/(8*mx))*Math.ceil(h/(8*my))*blocks*128;
    }
    if (marker === 0xda) {
      if (w === undefined) invalid();
      const multi = progressive || data.getUint8(p+2) < components;
      return { w, h, decoded: decodeSize(w,h), policy: minificationPolicy(w,h),
        coeffBytes:multi ? coeffBytes : 0 };
    }
    p += length;
  }
  throw Error('Incomplete JPEG header');
}

// One arena for the worker lifetime. The only large transferable output
// goes back to the worker after upload, including cancelled partial uploads.
export function createScratch(module, plan) {
  let pixels, rowBytes, eyeBytes, written, height;
  const noop = () => 0;
  function fail(code) {
    if (code === 2) throw RangeError('Decoder memory limit');
    throw Error('Damaged or unsupported JPEG');
  }
  function emitRows(ptr, y, rows, stride) {
    if (y !== written || rows < 1 || rows > stride || y + rows > height) fail(1);
    const memory = lib.memory.buffer;
    for (let eye = 0; eye < 2; eye++) {
      const source = new Uint8Array(memory, ptr + eye * stride * rowBytes, rows * rowBytes);
      pixels.set(source, eye * eyeBytes + y * rowBytes);
    }
    written += rows;
  }
  const { exports: lib } = new WebAssembly.Instance(module, {
    env: { fail, emitRows },
    wasi_snapshot_preview1: {
      environ_get: noop, environ_sizes_get: noop, fd_close: noop,
      fd_seek: noop, fd_write: noop, proc_exit: fail,
    },
  });
  lib._initialize();
  if (plan) lib.prepare(plan.wasmBytes);
  const initialStack = lib.__stack_pointer.value;
  return (bytes, limits, recycled, reduced = false, crc) => {
    // A malformed JPEG can throw through a WASM import. Rewind its C stack
    // as well as the arena before decoding the next photo.
    lib.__stack_pointer.value = initialStack;
    const src = lib.reserve(bytes.byteLength);
    new Uint8Array(lib.memory.buffer, src, bytes.byteLength).set(bytes);
    if (Number.isInteger(crc) && (lib.zip_crc(src,bytes.byteLength)>>>0) !== (crc>>>0))
      throw Error('ZIP checksum mismatch');
    const original = inspectJPEG(lib.memory.buffer, src, bytes.byteLength);
    const { w, h, decoded } = original;
    let size = fit(decoded, ...limits);
    if (reduced) size = fit(size, Math.max(2, Math.floor(size.width * .75)), size.height);
    height = size.height;
    rowBytes = size.width * 2;
    eyeBytes = rowBytes * height;
    const reuse = recycled?.byteLength >= 2 * eyeBytes;
    if (plan && !reuse) fail(2);
    pixels = reuse ? new Uint8Array(recycled) : new Uint8Array(2 * eyeBytes);
    written = 0;
    lib.decode(src, bytes.byteLength, w, h, size.width, height);
    if (written !== height) fail(1);
    const result = { ...original, size, reduced, reusedPixels: reuse, pixels: pixels.buffer,
      wasmBytes: lib.memory.buffer.byteLength };
    pixels = null;
    return result;
  };
}

