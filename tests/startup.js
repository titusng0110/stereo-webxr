import { chromium } from 'playwright-core';
const browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']});
try {
  const page=await browser.newPage();
  await page.goto(process.env.VIEWER_URL || 'http://127.0.0.1:8791/stereo-webxr/');
  await page.evaluate(()=>{ const el=document.createElement('input'); el.type='file'; el.id='bench'; document.body.append(el); });
  for (const type of ['store','deflate']) {
    await page.locator('#bench').setInputFiles('test-results/startup-'+type+'.zip');
    for (let i=0;i<3;i++) console.log(type, await page.evaluate(async()=>{
      const {Album,releaseZipWorkers}=await import('./album.js');
      const {inspectAlbum,sessionPlan,PhotoDecoder}=await import('./decode.js');
      const {createPhotoSlots,beginUpload}=await import('./gl.js');
      const file=document.querySelector('#bench').files[0];
      const album=new Album(), decoder=new PhotoDecoder(), signal=new AbortController().signal;
      const gl=document.createElement('canvas').getContext('webgl2');
      const times={};
      let last=performance.now();
      function log(key) { const now=performance.now();times[key]=Math.round((now-last)*10)/10;last=now; }
      await album.add([file]); log('index');
      await inspectAlbum(album.items,signal);log('headers');
      if(album.items.length!==150 || album.items.some(i=>i.header.error))throw Error('Invalid header in fixture');
      const plan=sessionPlan(album.items,[8192,8192]);
      const pool=createPhotoSlots(gl,plan.capacity,plan.mips);
      gl.finish();log('gpuStorage');
      await decoder.prepare(plan,signal);log('worker');
      const item=album.items[0];
      const read=item.readInto;
      item.readInto=async(...args)=>{await read(...args);log('extract');};
      const image=await decoder.load(item,signal);log('decode');
      const task=beginUpload(gl,image,plan.capacity,pool.slots[0],true);
      let steps=0;
      do { steps++; } while(!task.step());
      gl.finish();log('upload');
      await inspectAlbum(album.items,signal);log('cachedHeaders');
      decoder.recycle(image);decoder.reset();pool.destroy();
      await releaseZipWorkers(); await album.dispose();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return {...times,steps};
    }));
  }
} finally {await browser.close();}
