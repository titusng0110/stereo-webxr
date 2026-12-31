import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { Album, Playlist, byteLimit } from '../public/stereo-webxr/album.js';
import { photo, archive } from './fixtures.js';

test('mixed sources, natural sort, stable IDs, skips and additive batches', async () => {
  const album = new Album();
  const zip = await archive(['10.jpeg','2.JPG','sub/2.JPG','__MACOSX/a.jpg','sub/._bad.JPG','book.zip','plain.txt']);
  const batch = await album.add([photo('a.JPG'), zip, photo('b.JpEg'), new File(['bad'],'bad.ZIP')]);
  assert.equal(batch.received,4);
  assert.equal(batch.added,5);
  assert.equal(batch.errors.length,1);
  assert.deepEqual(album.items.map(i=>i.path||i.name), ['a.JPG','2.JPG','10.jpeg','sub/2.JPG','b.JpEg']);
  await album.add([]);
  await album.add([zip]);
  assert.equal(new Set(album.items.map(i=>i.id)).size,8);
  await album.dispose();
  assert.equal(album.items.length,0);
});

for (const options of [{level:0},{level:6},{zip64:true}]) {
  test('byte equality and repeated access ' + JSON.stringify(options), async () => {
    const album = new Album(), jpeg = photo();
    const result = await album.add([await archive(['a.jpg'], options, jpeg)]);
    assert.deepEqual(result.errors,[]);
    for (let i=0; i<2; i++) {
      const blob = await album.items[0].readBlob();
      assert.equal(blob.type,'image/jpeg');
      assert.deepEqual(await blob.arrayBuffer(), await jpeg.arrayBuffer());
    }
    await album.dispose();
  });
}

test('empty, encrypted, excessive size, unsupported method, bad CRC and spoofed output size', async () => {
  const zip = await archive(['x.jpg'], {level:0});
  async function altered(delta, value, short = false) {
    const data = Buffer.from(await zip.arrayBuffer());
    const base = data.indexOf(Buffer.from([80,75,1,2]));
    if (short) data.writeUInt16LE(value,base+delta);
    else data.writeUInt32LE(value,base+delta);
    return new File([data],'test.zip');
  }
  const album = new Album();
  const batch = await album.add([photo(),await archive([]),await archive(['a.jpg'],{password:'test'}),
    await altered(24,byteLimit+1),await altered(10,20,true), {name:'too.jpg',size:byteLimit+1}]);
  assert.equal(batch.added,1);
  assert.match(batch.errors.join(' '),/Encrypted/);
  assert.match(batch.errors.join(' '),/128 MiB/);
  assert.match(batch.errors.join(' '),/Deflate/);
  for (const broken of [await altered(16,0),await altered(24,20)]) {
    const result = await album.add([broken]);
    if (result.added) await assert.rejects(album.items.at(-1).readBlob());
    else assert.ok(result.errors.length);
  }
  assert.equal((await album.items[0].readBlob()).name, 'image.jpg');
  await album.dispose();
});

test('1,000-entry ZIP is lazy, abortable, and allows reading 101 directly', async () => {
  const zip = await archive(Array.from({length:1000},(_,i)=>i+1+'.jpg'), {level:0});
  const original = zip.slice.bind(zip);
  let bytes = 0;
  zip.slice = (...args) => { const part = original(...args); bytes += part.size; return part; };
  const album = new Album();
  assert.equal((await album.add([zip])).added,1000);
  assert.ok(bytes < zip.size/2);
  const item = album.items[100];
  assert.equal(item.path,'101.jpg');
  const controller = new AbortController();
  const read = item.readBlob(controller.signal);
  controller.abort();
  await assert.rejects(read);
  const before = bytes;
  assert.equal((await item.readBlob()).size, photo().size);
  assert.ok(bytes-before < zip.size/10);
  await album.dispose();
});

test('100 + 1 + 100 and 1,000 entries wrap both ways with no cap', async () => {
  const album = new Album();
  for (const size of [100,1,100,799]) {
    await album.add(Array(size).fill(photo()));
    const list = new Playlist(album.items,0,async i=>i,assert.fail);
    list.request();
    for (let i=0;i<album.items.length;i++) {
      await tick();
      assert.equal(list.pending.id, album.items[i].id);
      list.move(1);
    }
    assert.equal(list.cursor,0);
    list.move(-1);
    assert.equal(list.cursor,album.items.length-1);
    list.stop();
  }
});

test('failed cursor, coalesced moves and late exit discard stale results', async () => {
  const pending = [], errors = [];
  const list = new Playlist([0,1,2,3],0,i=>new Promise((resolve,reject)=>pending.push({i,resolve,reject})),e=>errors.push(e));
  list.request();
  list.move(1); list.move(1);
  assert.equal(pending.length,1);
  pending[0].resolve('stale');
  await tick();
  assert.equal(pending[1].i,2);
  pending[1].reject(Error('bad'));
  await tick();
  assert.equal(errors.length,1);
  list.move(1);
  assert.equal(list.cursor,3);
  list.stop();
  pending[2].resolve('late');
  await tick();
  assert.equal(list.pending,null);
});

test('cancelling Deflate during payload reads does not poison re-entry', async () => {
  const bytes = new Uint8Array(4*1024*1024);
  for (let i=0;i<bytes.length;i+=65536) crypto.getRandomValues(bytes.subarray(i,i+65536));
  const file = new File([bytes],'payload.jpg');
  const zip = await archive(['payload.jpg'],{level:1},file);
  const album = new Album();
  assert.equal((await album.add([zip])).added,1);
  const item = album.items[0];
  const controller = new AbortController();
  const slice = zip.slice.bind(zip);
  let received = 0;
  zip.slice = (...args) => {
    const part = slice(...args);
    received += part.size;
    if (received>262144) controller.abort();
    return part;
  };
  await assert.rejects(item.readBlob(controller.signal));
  assert.ok(received>262144 && received<zip.size);
  zip.slice=slice;
  assert.deepEqual(await (await item.readBlob()).arrayBuffer(),bytes.buffer);
  await album.dispose();
});

test('entry reads only header prefixes, caches metadata and leaves ZIP contents reusable',async()=>{
  const {inspectAlbum,sessionPlan}=await import('../public/stereo-webxr/decode.js');
  const album=new Album(), jpeg=photo('entry.jpg',640,401,true);
  assert.ok(jpeg.size>4096);
  await album.add([jpeg,await archive(['a.jpg'],{level:0},jpeg),
    await archive(['b.jpg'],{level:6},jpeg),new File(['broken'],'bad.jpg')]);
  const signal=new AbortController().signal;
  let probes=0;
  for (const item of album.items) {
    const prefix=item.prefix;
    item.prefix=(n,signal)=>{probes++; assert.ok(n<=4096); return prefix(n,signal);};
  }
  await inspectAlbum(album.items,signal);
  await inspectAlbum(album.items,signal);
  assert.equal(probes,4);
  assert.ok(album.items.at(-1).header.error);
  for(const item of album.items.slice(0,3)) {
    assert.equal(item.header.w,640,item.header.error);
    const buffer=new Uint8Array(item.bytes);
    await item.readInto(buffer,signal);
    assert.deepEqual(buffer.buffer,await jpeg.arrayBuffer());
  }
  assert.equal(sessionPlan(album.items,[4096,2048]).inputBytes,jpeg.size);
  await album.dispose();
});

test('large Deflate and Store album scans read bounded prefixes and preserve ZIP CRC',async()=>{
  const {inspectAlbum}=await import('../public/stereo-webxr/decode.js');
  const {crc32}=await import('node:zlib');
  const jpeg = photo('noise.jpg',1200,601,true);
  const raw = new Uint8Array(await jpeg.arrayBuffer());
  // Add several legal comment segments that exceed the initial header read.
  const extended=new File([raw.subarray(0,2),new Uint8Array([255,254,32,2]),
    new Uint8Array(8192),raw.subarray(2)],'comments.jpg');
  for(const level of [0,6]) {
    const zip = await archive(['comments.jpg'],{level},extended);
    const album = new Album();
    await album.add([zip]);
    const [item]=album.items;
    const signal=new AbortController().signal;
    await inspectAlbum(album.items,signal);
    assert.equal(item.header.w,1200,item.header.error);
    const target=new Uint8Array(item.bytes);
    await item.readInto(target,signal,true);
    if (!level) assert.equal(item.crc>>>0,crc32(target));
    else assert.equal(item.crc,undefined);
    await album.dispose();
  }
});

test('selection computes both workspace sizes before entry and accounts for appended groups',async()=>{
  const {inspectAlbum,albumPlans}=await import('../public/stereo-webxr/decode.js');
  const album=new Album(),signal=new AbortController().signal;
  await album.add([photo('wide.jpg',4400,20)]);
  await inspectAlbum(album.items,signal);
  const first=albumPlans(album.items,[8192,8192]);
  assert.equal(first.normal.capacity.width,4400);
  assert.equal(first.low.capacity.width,4096);
  assert.equal(first.low.capacity.height,20);
  album.items[0].prefix=()=>assert.fail('First batch read a second time');
  await album.add([photo('tall.jpg',12,2500)]);
  await inspectAlbum(album.items,signal);
  const both=albumPlans(album.items,[8192,8192]);
  assert.deepEqual(both.normal.capacity,{width:4400,height:2500});
  assert.deepEqual(both.low.capacity,{width:4096,height:2048});
  await album.dispose();
});
