import { BlobReader, ZipReader, configure, terminateWorkers } from './vendor/zip.js';

export { terminateWorkers as releaseZipWorkers };

configure({
  maxWorkers: 1,
  terminateWorkerTimeout: -1,
  // Use the local zip.js distribution's embedded worker.
  useWebWorkers: typeof Worker !== 'undefined',
});

export const byteLimit = 128 * 1024 * 1024;
const jpeg = /\.jpe?g$/i;
const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function validateEntry(e, size) {
  if (e.encrypted) return 'Encrypted entry';
  if (e.diskNumberStart) return 'Split ZIP';
  if (![0, 8].includes(e.compressionMethod)) return 'Use Store or Deflate';
  if (e.uncompressedSize > byteLimit || e.compressedSize > byteLimit) return 'Over 128 MiB';
  if (![e.offset, e.compressedSize, e.uncompressedSize].every(n => Number.isSafeInteger(n) && n >= 0)
      || e.offset + 30 + e.compressedSize > size || !e.uncompressedSize) return 'Invalid entry bounds';
}

// Coalesce the ZIP local header and the first JPEG bytes in one read.
// For Deflate feed short compressed ranges until the requested prefix is
// available. Reading the photo itself still checks the entire entry and CRC.
async function zipPrefix(file, entry, length, signal) {
  signal.throwIfAborted();
  const deflated = entry.compressionMethod === 8;
  const first = await file.slice(entry.offset,entry.offset+30+512+
    (deflated ? 8192 : Math.min(length,16384))).arrayBuffer();
  const local = new DataView(first);
  if (local.getUint32(0,true) !== 0x04034b50 || local.getUint16(8,true) !== entry.compressionMethod ||
      (local.getUint16(6,true) & 1)) throw Error('Invalid ZIP entry');
  const start = 30+local.getUint16(26,true)+local.getUint16(28,true);
  const end = start+entry.compressedSize;
  if (entry.offset+end > file.size) throw Error('Invalid ZIP bounds');
  if (!deflated) {
    if (entry.compressedSize !== entry.uncompressedSize) throw Error('Invalid stored entry');
    if (start+length<=first.byteLength) return first.slice(start,start+length);
    return file.slice(entry.offset+start,entry.offset+start+length).arrayBuffer();
  }
  let inflate;
  try { inflate = new DecompressionStream('deflate-raw'); }
  catch { return libraryPrefix(entry,length,signal); }
  let pos=start;
  const stream = new ReadableStream({
    async pull(controller) {
      signal.throwIfAborted();
      if (pos>=end) { controller.close(); return; }
      const next=Math.min(end,pos<first.byteLength ? first.byteLength : pos+16384);
      const chunk=pos<first.byteLength ? new Uint8Array(first,pos,next-pos) :
        new Uint8Array(await file.slice(entry.offset+pos,entry.offset+next).arrayBuffer());
      pos=next;
      controller.enqueue(chunk);
    },
  });
  const reader=stream.pipeThrough(inflate,{signal}).getReader();
  const bytes=new Uint8Array(length);
  try {
    for (let offset=0;offset<length;) {
      const {value,done}=await reader.read();
      if (done) throw Error('Truncated JPEG header');
      const part=value.subarray(0,length-offset);
      bytes.set(part,offset);
      offset+=part.length;
    }
    return bytes.buffer;
  } finally { await reader.cancel().catch(()=>{}); }
}

async function libraryPrefix(entry, length, signal) {
  const prefix = new Uint8Array(length);
  let used = 0;
  const done = Error('Header complete');
  const sink = new WritableStream({
    write(chunk) {
      const part = chunk.subarray(0,length-used);
      prefix.set(part,used);
      used += part.length;
      if (used === length && length < entry.uncompressedSize) throw done;
    },
  });
  try { await entry.getData(sink, { signal, useWebWorkers:false }); }
  catch (error) { if (error !== done && used !== length) throw error; }
  signal.throwIfAborted();
  if (used !== length) throw Error('Truncated JPEG header');
  return prefix.buffer;
}

// zip.js checks headers, bounds and size. The regular readers verify CRC here.
// The decoder-only path verifies it in WASM immediately before decoding.
async function extract(entry, signal, target, checkSignature = true) {
  signal?.throwIfAborted();
  let bytes = 0;
  const parts = [];
  const sink = new WritableStream({
    write(chunk) {
      signal?.throwIfAborted();
      bytes += chunk.byteLength;
      if (bytes > Math.min(byteLimit, entry.uncompressedSize)) throw Error('Invalid expanded size');
      if (target) target.set(chunk, bytes - chunk.byteLength);
      else parts.push(chunk);
    },
  });
  await entry.getData(sink, { checkSignature, signal });
  signal?.throwIfAborted();
  if (bytes !== entry.uncompressedSize) throw Error('Truncated ZIP entry');
  if (!target) return new Blob(parts, { type: 'image/jpeg' });
}

export class Album {
  items = [];
  readers = [];
  batch = 0;

  async add(files, progress = () => {}) {
    const batch = ++this.batch;
    const before = this.items.length;
    const errors = [];
    let archives = 0, loose = 0;
    for (const [index, file] of files.entries()) {
      progress(index + 1, files.length);
      const id = batch + '-' + index;
      if (jpeg.test(file.name)) {
        if (file.size > byteLimit || !file.size) {
          errors.push(file.name + ' — Empty or over 128 MiB');
          continue;
        }
        this.items.push({
          id, name: file.name, bytes: file.size,
          prefix: length => file.slice(0,length).arrayBuffer(),
          async readBlob(signal) {
            signal?.throwIfAborted();
            return file;
          },
          async readInto(target, signal) {
            let offset = 0;
            await file.stream().pipeTo(new WritableStream({
              write(chunk) { target.set(chunk,offset); offset += chunk.byteLength; },
            }), {signal});
            if (offset !== file.size) throw Error('Truncated JPEG');
          },
        });
        loose++;
      } else if (/\.zip$/i.test(file.name)) {
        const reader = new ZipReader(new BlobReader(file));
        try {
          const group = [];
          let ordinal = 0;
          for await (const entry of reader.getEntriesGenerator()) {
            const path = entry.filename;
            if (entry.directory || !jpeg.test(path) || /(^|[/\\])(__MACOSX[/\\]|\._)/i.test(path)) continue;
            const name = file.name + ' / ' + path;
            const reason = validateEntry(entry, file.size);
            if (reason) errors.push(name + ' — ' + reason);
            else group.push({
              id: id + '-' + ordinal, name, path, bytes: entry.uncompressedSize,
              prefix: (length, signal) => zipPrefix(file,entry,length,signal),
              readBlob: signal => extract(entry, signal),
              // Deflate already validates during inflation. Only Store
              // benefits from moving the checksum into the JPEG worker.
              crc: entry.compressionMethod === 0 ? entry.signature : undefined,
              readInto: (target, signal, verifyInDecoder = false) =>
                extract(entry, signal, target, !verifyInDecoder || entry.compressionMethod !== 0 ||
                  !Number.isInteger(entry.signature)),
            });
            ordinal++;
          }
          if (!group.length) throw Error('No eligible JPEGs');
          group.sort((a, b) => order.compare(a.path, b.path)); // stable on ties
          for (const item of group) this.items.push(item);
          this.readers.push(reader);
          archives++;
        } catch (error) {
          await reader.close();
          errors.push(file.name + ' — ' + error.message);
        }
      } else errors.push(file.name + ' — Choose a JPEG or ZIP');
    }
    return { received: files.length, added: this.items.length - before, archives, loose, errors };
  }

  async dispose() {
    this.items.length = 0;
    await Promise.all(this.readers.splice(0).map(r => r.close()));
  }
}

// One in-flight load per session. A new request cancels the old one and
// replaces the queued destination. The cursor can pass a failed photo.
export class Playlist {
  committed = -1;
  generation = 0;
  running = false;

  constructor(items, initial, load, failed, release = () => {}) {
    Object.assign(this, { items, cursor: initial, load, failed, release });
  }

  move(delta) {
    const count = this.items.length;
    if (count < 2) return;
    this.cursor = (this.cursor + delta + count) % count;
    this.request();
  }

  request() {
    this.generation++;
    // Cancel extraction immediately. If the synchronous WASM decode has
    // started, recover its buffers before serving the latest cursor.
    this.abort?.abort('superseded');
    if (this.pending) this.release(this.pending);
    this.pending = null;
    if (!this.running) this.drain();
  }

  async drain() {
    this.running = true;
    while (!this.stopped) {
      const { cursor, generation } = this;
      this.abort = new AbortController();
      try {
        const result = await this.load(this.items[cursor], this.abort.signal);
        if (generation === this.generation) this.pending = result;
        else this.release(result);
      } catch (error) {
        if (generation === this.generation) this.failed(error);
      }
      if (generation === this.generation) break;
    }
    this.abort = null;
    this.running = false;
  }

  stop() {
    this.stopped = true;
    this.generation++;
    this.abort?.abort();
    if (this.pending) this.release(this.pending);
    this.pending = null;
  }
}
