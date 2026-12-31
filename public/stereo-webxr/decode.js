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

// Cache dimensions only. Re-evaluate all limits on every session, including
// when the same album is reopened after changing the memory checkbox.
export async function inspectAlbum(items, signal, progress = () => {}) {
  for (let i=0;i<items.length;i++) {
    const item = items[i];
    signal.throwIfAborted();
    if (item.header) continue;
    progress(i+1,items.length);
    try {
      for (let length=Math.min(4096,item.bytes);;length=Math.min(length*2,item.bytes)) {
        const prefix = await item.prefix(length,signal);
        signal.throwIfAborted();
        try { item.header = inspectJPEG(prefix); break; }
        catch (error) {
          if (length>=item.bytes || error.message!=='Incomplete JPEG header') throw error;
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      item.header = { error:error.message };
    }
  }
}

// Size the IJG arena per image, including its own compressed input, rows,
// MCU coefficient blocks for multi-scan files, and widened Lanczos taps.
// Scratch that is not proportional to pixels includes aligned IJG pools.
function arenaBytes({w,h,coeffBytes}, {width,height}, input) {
  let bytes = input + 256*1024 + w*160 + Math.min(32,height)*width*4;
  if (coeffBytes) bytes += coeffBytes + Math.ceil(h/8)*128;
  if (width!==w || height!==h) {
    const rows = Math.min(h,Math.ceil(6*h/height));
    bytes += rows*width*12 + 24*(w/2+h) + 40*(width/2+height);
  }
  return Math.ceil(bytes);
}

export function sessionPlan(items, hardware, lowMemory = false) {
  // First calculate the album envelope at normal resolution. The checkbox
  // clamps its axes independently, never the aspect ratio of a photo.
  const limits = lowMemory ? [Math.min(hardware[0],4096),Math.min(hardware[1],2048)] : hardware;
  let width=0,height=0,pixels=0,inputBytes=0,wasmBytes=0,mips=false;
  for (const {header,bytes} of items) {
    if (!header || header.error) continue;
    const normal = fit(header.decoded,...hardware);
    const size = fit(header.decoded,...limits);
    const required = arenaBytes(header,size,bytes);
    if (required > 510*1024*1024) continue;
    width = Math.max(width,normal.width);
    height = Math.max(height,normal.height);
    pixels = Math.max(pixels,normal.width*normal.height);
    inputBytes = Math.max(inputBytes,bytes);
    wasmBytes = Math.max(wasmBytes,required);
    mips ||= header.policy.mipmaps;
  }
  if (!pixels) throw Error('No supported upright SBS photos fit decoder memory');
  width = Math.min(width,limits[0]);
  height = Math.min(height,limits[1]);
  return {capacity:{width,height},inputBytes,outputBytes:Math.min(pixels,width*height)*4,wasmBytes,mips,limits};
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
  return (bytes, limits, recycled, reduced = false) => {
    // A malformed JPEG can throw through a WASM import. Rewind its C stack
    // as well as the arena before decoding the next photo.
    lib.__stack_pointer.value = initialStack;
    const src = lib.reserve(bytes.byteLength);
    new Uint8Array(lib.memory.buffer, src, bytes.byteLength).set(bytes);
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

export function decode(buffer, module, limits) {
  const bytes = new Uint8Array(buffer);
  try { return createScratch(module)(bytes, limits); }
  catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return createScratch(module)(bytes, limits, null, true);
  }
}

let compiled;
function compile() {
  return compiled ??= WebAssembly.compileStreaming(fetch(new URL('./vendor/jpeg.wasm', import.meta.url)))
    .catch(e => { compiled=null; throw e; });
}

export class PhotoDecoder {
  reset() {
    this.rejectPending?.(new DOMException('Decoder stopped','AbortError'));
    this.rejectPending = null;
    this.worker?.terminate();
    this.worker = null;
    this.input = null;
  }

  recycle(image) {
    if (this.worker && image.pixels?.byteLength)
      this.worker.postMessage({ recycle: image.pixels }, [image.pixels]);
    else image.pixels?.transfer?.(0);
    image.pixels = null;
  }

  async send(message, transfer, signal) {
    const worker = this.worker;
    let abort;
    try {
      return await new Promise((resolve, reject) => {
        this.rejectPending = reject;
        abort = () => { if (signal.reason !== 'superseded') reject(signal.reason); };
        signal.addEventListener('abort',abort);
        worker.onerror = event => reject(Error(event.message || 'Decoder unavailable'));
        worker.onmessage = ({data}) => {
          if (data.input) { this.input=data.input; data.input=null; }
          if (data.error) reject(Error(data.error));
          else resolve(data);
        };
        worker.postMessage(message,transfer);
      });
    } finally {
      this.rejectPending = null;
      signal.removeEventListener('abort',abort);
      worker.onmessage = worker.onerror = null;
    }
  }

  async prepare(plan, signal) {
    const module = await compile();
    signal.throwIfAborted();
    this.input = new ArrayBuffer(plan.inputBytes);
    this.worker = new Worker(new URL('./worker.js', import.meta.url), {type:'module'});
    return this.send({module,plan},[],signal);
  }

  async load(item, signal) {
    signal.throwIfAborted();
    if (item.header?.error) throw Error(item.header.error);
    if (!this.input || item.bytes > this.input.byteLength) throw Error('JPEG exceeds session allocation');
    const input = new Uint8Array(this.input,0,item.bytes);
    await item.readInto(input,signal);
    signal.throwIfAborted();
    return this.send({input},[input.buffer],signal);
  }
}

// Standalone decoder used by the pixel-comparison harness.
export async function loadPhoto(item, signal, limits) {
  const blob = await item.readBlob(signal);
  const module = await compile();
  signal.throwIfAborted();
  return decode(await blob.arrayBuffer(),module,limits);
}
