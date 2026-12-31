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
  let w, h;
  for (let p = 2; p + 3 < lengthBytes;) {
    if (data.getUint8(p++) !== 255) invalid();
    while (data.getUint8(p) === 255) p++;
    const marker = data.getUint8(p++);
    const length = data.getUint16(p);
    if (length < 2 || p + length > lengthBytes) invalid();
    if (marker === 0xe1 && length >= 8 && data.getUint32(p+2) === 0x45786966 && !data.getUint16(p+6))
      upright(new DataView(buffer, offset+p+8, length-8));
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

// One arena for the worker lifetime. The only large transferable output
// goes back to the worker after upload, including cancelled partial uploads.
export function createScratch(module) {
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
  return (bytes, limits, recycled, reduced = false) => {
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

  async load(item, signal, limits) {
    // ZIP extraction streams into reusable compressed-image storage. The
    // worker returns ownership of that buffer alongside the decoded pair.
    let input, blob;
    if (item.readInto) {
      if (!this.input || this.input.byteLength < item.bytes)
        this.input = new ArrayBuffer(2 ** Math.ceil(Math.log2(item.bytes)));
      input = new Uint8Array(this.input, 0, item.bytes);
      await item.readInto(input, signal);
    } else blob = await item.readBlob(signal);
    signal.throwIfAborted();
    compiled ??= WebAssembly.compileStreaming(fetch(new URL('./vendor/jpeg.wasm', import.meta.url)))
      .catch(e => { compiled = null; throw e; });
    const module = await compiled;
    signal.throwIfAborted();
    this.worker ??= new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const worker = this.worker;
    let abort;
    try {
      const result = await new Promise((resolve, reject) => {
        this.rejectPending = reject;
        abort = () => {
          if (signal.reason !== 'superseded') reject(signal.reason);
        };
        signal.addEventListener('abort', abort);
        worker.onerror = event => reject(Error(event.message || 'Decoder unavailable'));
        worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data);
        worker.postMessage({ blob, input, module, limits }, input ? [input.buffer] : []);
      });
      if (result.input) {
        this.input = result.input;
        result.input = null;
      }
      return result;
    } catch (error) {
      this.reset();
      throw error;
    } finally {
      this.rejectPending = null;
      signal.removeEventListener('abort', abort);
      worker.onmessage = worker.onerror = null;
    }
  }
}

export async function loadPhoto(item, signal, limits) {
  const decoder = new PhotoDecoder();
  try { return await decoder.load(item, signal, limits); }
  finally { decoder.reset(); }
}
