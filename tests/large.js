import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { Album } from '../public/stereo-webxr/album.js';
import { archive } from './fixtures.js';
import { createScratch, inspectAlbum, sessionPlan } from '../public/stereo-webxr/decode.js';

const mod = new WebAssembly.Module(readFileSync('public/stereo-webxr/vendor/jpeg.wasm'));
for (const [w,h] of [[12000,3999],[12000,4000],[12000,4001],[16000,6000]]) {
  const file = new File([readFileSync('test-results/'+w+'-'+h+'.jpg')],'test.jpg');
  const album = new Album();
  await album.add([file, await archive(['test.jpg'],{level:8},file)]);
  assert.equal(album.items.length,2);
  const signal = new AbortController().signal;
  await inspectAlbum(album.items,signal);
  const plan = sessionPlan(album.items,[16384,16384]);
  const scan = createScratch(mod,plan);
  const input = new Uint8Array(plan.inputBytes), output = new ArrayBuffer(plan.outputBytes);
  for (const item of album.items) {
    assert.equal(item.header.w,w,item.header.error);
    await item.readInto(input,signal);
    const { size, pixels, policy, wasmBytes } = scan(input,plan.limits,output);
    assert.equal(pixels,output);
    console.log(item.name,w,h,size,policy.minFilter,wasmBytes,'WASM bytes');
    assert.ok(wasmBytes<32*1024*1024,'Baseline test JPEG used excessive decoder memory');
    const bytes = new Uint8Array(pixels);
    assert.equal(bytes.length,size.width*size.height*4);
    assert.equal(size.width%2,0);
    assert.ok(size.width*size.height<=48e6);
    assert.equal(policy.mipmaps,h<=4000);
    if(h<=4000) assert.deepEqual(size,{width:w,height:h});
    if(w===16000) assert.deepEqual(size,{width:11312,height:4242});
    for (let row=0;row<size.height;row++) {
      const offset = row * size.width * 2;
      assert.ok(bytes[offset]>200 && bytes[bytes.length/2+offset+2]>140);
    }
  }
  await album.dispose();
}
