import { fit } from './geometry.js';
import { inspectJPEG, createScratch } from './jpeg-core.js';
import workerSource from './vendor/decoder-source.js';
export { inspectJPEG, createScratch };

// Cache dimensions only. Re-evaluate all limits on every session, including
// when the same album is reopened after changing the memory checkbox.
async function inspectItem(item,signal) {
  try {
    for (let length=Math.min(4096,item.bytes);;length=Math.min(length*2,item.bytes)) {
      const prefix = await item.prefix(length,signal);
      signal.throwIfAborted();
      try { item.header = inspectJPEG(prefix); return; }
      catch (error) {
        if (length>=item.bytes || error.message!=='Incomplete JPEG header') throw error;
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    item.header = { error:error.message };
  }
}

// Bound simultaneous file reads. Never retain a prefix or decode a photo
// during discovery. Re-entry only has to inspect newly appended items.
export async function inspectAlbum(items, signal, progress = () => {}) {
  let next=0, complete=0;
  const total=items.length;
  async function read() {
    while (next<total) {
      signal.throwIfAborted();
      const item=items[next++];
      if (!item.header) {
        await inspectItem(item,signal);
        progress(++complete,total);
      } else complete++;
    }
  }
  await Promise.all(Array.from({length:Math.min(4,total)},read));
}

// Size the IJG arena per image, including its own compressed input, rows,
// MCU coefficient blocks for multi-scan files, and widened Lanczos taps.
// Scratch that is not proportional to pixels includes aligned IJG pools.
function arenaBytes({w,h,coeffBytes}, {width,height}, input) {
  let bytes = input + 256*1024 + w*160 + Math.min(32,height)*width*4;
  if (coeffBytes) bytes += coeffBytes + Math.ceil(h/8)*128;
  if (width!==w || height!==h) {
    const rows = Math.min(h,Math.ceil(6*h/height));
    bytes += (rows+1)*width*12 + 24*(w/2+h) + 40*(width/2+height);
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

export function textureLimits(gl) {
  const max=gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const viewport=gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  return [Math.min(max,viewport[0]),Math.min(max,viewport[1])];
}

// Cache only numerical sizes, not any image or session buffers. Preparing
// both choices makes toggling the checkbox independent of album size.
export function albumPlans(items, hardware) {
  return {
    count: items.length, hardware,
    normal: sessionPlan(items,hardware),
    low: sessionPlan(items,hardware,true),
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
export function compile() {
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
    const url=URL.createObjectURL(new Blob([workerSource],{type:'text/javascript'}));
    try {
      this.worker = new Worker(url,{type:'module',name:'stereo-jpeg'});
      return await this.send({module,plan},[],signal);
    } finally { URL.revokeObjectURL(url); }
  }

  async load(item, signal, timing) {
    signal.throwIfAborted();
    if (item.header?.error) throw Error(item.header.error);
    if (!this.input || item.bytes > this.input.byteLength) throw Error('JPEG exceeds session allocation');
    const input = new Uint8Array(this.input,0,item.bytes);
    await item.readInto(input,signal,true);
    signal.throwIfAborted();
    if (timing && !timing.shown) timing.read = performance.now();
    const image = await this.send({input,crc:item.crc},[input.buffer],signal);
    if (timing && !timing.shown) timing.decoded = performance.now();
    return image;
  }
}

// Standalone decoder used by the pixel-comparison harness.
export async function loadPhoto(item, signal, limits) {
  const blob = await item.readBlob(signal);
  const module = await compile();
  signal.throwIfAborted();
  return decode(await blob.arrayBuffer(),module,limits);
}
