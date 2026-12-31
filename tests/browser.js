import { layoutPreview } from "./layout.js";
import { exerciseInputs } from "./inputs.js";
import { installRuntime } from './entry.js';
import { exerciseSession } from "./session.js";
import { strict as assert } from 'node:assert';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { archive, photo } from './fixtures.js';

const url = process.env.VIEWER_URL || 'http://127.0.0.1:8791/stereo-webxr';
const origin = new URL(url).origin;
await mkdir('test-results',{recursive:true});
const browser = await chromium.launch({
  channel:'chrome', args:['--enable-unsafe-swiftshader', ...(process.env.CF_EDGE ?
    ['--host-resolver-rules=MAP titusng.net ' + process.env.CF_EDGE] : [])],
});
try {
  const page = await browser.newPage({viewport:{width:1200,height:800}});
  const errors = [], requests = [];
  page.on('pageerror', e=>errors.push(e.message));
  page.on('console', m=> { if (m.type()==='error') console.error(m.text()); });
  page.on('request', r=>requests.push([r.method(),r.url()]));
  await page.goto(url);
  assert.equal(page.url(),url+'/');
  await page.getByText(/VR unavailable here/).waitFor({timeout:5000});
  await page.screenshot({path:'test-results/desktop.png'});
  assert.ok(await page.locator('#enter').isDisabled());
  const jpeg = photo('private-LR.JPG');
  const zip = await archive(['10.jpeg','2.JPG','folder/name.jpg'], { level: 8 },jpeg,'private-album.zip');
  const files = await Promise.all([jpeg,zip,photo('private-B.jpeg')].map(async f=>({
    name:f.name,mimeType:'',buffer:Buffer.from(await f.arrayBuffer()),
  })));
  const input = page.locator('#media');
  await input.setInputFiles(files);
  await page.getByText(/Received 3 files · Added 5 photos/).waitFor({timeout:5000});
  assert.equal(await input.inputValue(),'');
  await input.setInputFiles([]);
  assert.equal(await page.locator('#count').innerText(),'5 photos');
  await input.setInputFiles([files[1]]);
  await page.getByText(/8 total/).waitFor();
  await page.setViewportSize({width:375,height:812});
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await page.screenshot({path:'test-results/mobile.png',fullPage:true});

  // Keep FileList in a separate test input to exercise lazy worker reads.
  await page.evaluate(()=>{
    const input = document.createElement('input');
    input.type='file'; input.multiple=true; input.id='test';
    document.body.append(input);
  });
  await page.locator('#test').setInputFiles(files);
  const chart = await page.evaluate(async () => {
    const { Album } = await import('./album.js');
    const { loadPhoto } = await import('./decode.js');
    const { renderer, upload, beginUpload, viewports } = await import('./gl.js');
    const album = new Album();
    const result = await album.add([...document.querySelector('#test').files]);
    const signal = new AbortController().signal;
    const load = i=>loadPhoto(album.items[i],signal,[8192,8192]);
    const loose = await load(0), zipped = await load(1);
    const a = new Uint8Array(loose.pixels), b = new Uint8Array(zipped.pixels);
    if (a.length!==b.length || !a.every((v,i)=>v===b[i])) throw Error('ZIP mismatch');
    const canvas = new OffscreenCanvas(2048,1024);
    const ctx = canvas.getContext('2d');
    for(let i=0;i<2;i++) {
      ctx.save(); ctx.translate(i*1024,0);
      ctx.fillStyle='#142532';ctx.fillRect(0,0,1024,1024);
      ctx.strokeStyle=i?'#ffa876':'#73efd1'; ctx.lineWidth=12;
      ctx.strokeRect(10,10,1004,1004);
      ctx.beginPath();ctx.arc(512,512,290,0,Math.PI*2);ctx.stroke();
      ctx.fillStyle='white';ctx.textAlign='center';ctx.font='bold 350px sans-serif';
      ctx.fillText(i?'R':'L',512,630);
      ctx.font='bold 80px sans-serif';ctx.fillText('↑ TOP',415,130);
      ctx.font='bold 50px sans-serif';
      for(const [x,y,t] of [[65,86,'1'],[955,86,'2'],[955,960,'3'],[65,960,'4']]) ctx.fillText(t,x,y);
      ctx.restore();
    }
    const blob = await canvas.convertToBlob({type:'image/jpeg',quality:.97});
    const image = await loadPhoto({readBlob:()=>blob},signal,[2048,1024]);
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) throw Error('WebGL2 unavailable');
    const draw = renderer(gl);
    const { minificationPolicy } = await import('./geometry.js');
    const generate = gl.generateMipmap.bind(gl);
    let generated = 0;
    gl.generateMipmap = target => { generated++; generate(target); };
    // Keep GPU allocations small while selecting filters from original dimensions.
    for (const height of [3999,4000,4001]) {
      const policy = minificationPolicy(12000,height);
      const {textures} = upload(gl,{...loose,policy});
      for (const texture of textures) {
        gl.bindTexture(gl.TEXTURE_2D,texture);
        const filter = gl.getTexParameter(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER);
        if (filter !== (height>4000?gl.LINEAR:gl.LINEAR_MIPMAP_LINEAR)) throw Error('Threshold filter');
        gl.deleteTexture(texture);
      }
      if (generated !== (height>4000?0:2)) throw Error('Mipmap count');
      generated = 0;
    }
    const pair = upload(gl,image);
    for(const texture of pair.textures) {
      gl.bindTexture(gl.TEXTURE_2D,texture);
      if(gl.getTexParameter(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER)!==gl.LINEAR_MIPMAP_LINEAR) throw Error('Bad filter');
    }
    const colorTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,colorTexture);
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,2048,1024);
    const subs = [0,1024].map(x=>({colorTexture,viewport:{x,y:0,width:1024,height:1024}}));
    const read = new Uint8Array(image.pixels.byteLength);
    const expected = new Uint8Array(image.pixels);
    const repeated = width => subs.map(()=>({colorTexture, colorTextureWidth:2048, colorTextureHeight:1024,
      viewport:{x:0,y:0,width,height:width?1024:0}}));
    for(const targets of [subs,repeated(2048),repeated(1024),repeated(0),[subs[0],subs[0]]]) {
      // Clear the destination between fixtures so a missing eye can't pass
      // by retaining a previous fixture's correctly rendered pixels.
      const clear = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER,clear);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,colorTexture,0);
      gl.clearColor(0,0,0,0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.deleteFramebuffer(clear);
      draw.photo(targets,viewports(...targets,image.size),pair.textures);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,colorTexture,0);
      gl.readPixels(0,0,2048,1024,gl.RGBA,gl.UNSIGNED_BYTE,read);
      gl.deleteFramebuffer(fbo);
      for(let y=0;y<1024;y++) for(let x=0;x<2048;x++) {
        const source = ((Math.floor(x/1024)*1024+1023-y)*1024+x%1024)*4;
        const dest = (y*2048+x)*4;
        for(let c=0;c<4;c++) if(Math.abs(expected[source+c]-read[dest+c])>1)
          throw Error('Pixel mismatch at '+x+','+y);
      }
    }
    // Reuse the chart's larger backing textures for a small red/blue test
    // pair. Neither eye may sample old chart pixels from unused storage.
    const smaller = beginUpload(gl,loose,image.size,pair).step();
    if (smaller.textures[0] !== pair.textures[0] || smaller.textures[1] !== pair.textures[1])
      throw Error('Texture storage not reused');
    draw.photo(subs,viewports(...subs,image.size),smaller.textures,loose.size,image.size);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,colorTexture,0);
    gl.readPixels(0,0,2048,1024,gl.RGBA,gl.UNSIGNED_BYTE,read);
    for (let eye=0;eye<2;eye++) {
      const w=loose.size.width/2,h=loose.size.height;
      for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
        const src=4*((eye*h+h-1-y)*w+x);
        const dst=4*((512-h/2+y)*2048+eye*1024+512-w/2+x);
        for(let c=0;c<4;c++) if(Math.abs(a[src+c]-read[dst+c])>1)
          throw Error('Stale pixel in reused texture');
      }
      if(read[eye*4096+3]!==0) throw Error('Uncleared margin');
    }
    gl.deleteFramebuffer(fbo);
    draw.destroy();
    await album.dispose();
    return await new Promise(resolve=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.readAsDataURL(blob);
    });
  });
  await writeFile('test-results/eye-chart.jpg',Buffer.from(chart,'base64'));
  await writeFile("test-results/layout.png",Buffer.from(await page.evaluate(layoutPreview,chart),"base64"));
  const panels = await page.evaluate(async () => {
    const {createPanels} = await import('./geometry.js');
    const {paintPanel,atlasWidth,atlasHeight} = await import('./gl.js');
    const canvas = document.createElement('canvas');
    canvas.width=atlasWidth;canvas.height=atlasHeight;
    return [15,40,1000].map(total=>{
      paintPanel(canvas.getContext('2d'),{dm:36,cursor:Math.min(16,total-1),panels:createPanels(total),total});
      return canvas.toDataURL().split(',')[1];
    });
  });
  for (const [i,n] of [15,40,1000].entries())
    await writeFile('test-results/panel-'+n+'.png',Buffer.from(panels[i],'base64'));
  await writeFile("test-results/tracked-inputs.png",Buffer.from(await page.evaluate(exerciseInputs),"base64"));
  console.log("Simulated XR lifecycle", await page.evaluate(exerciseSession));
  if (process.env.QUEST_ALBUM) {
    await page.evaluate(()=>{
      const input = document.createElement('input');
      input.type='file';input.id='large';
      input.dataset.low = 'no';
      document.body.append(input);
    });
    await page.locator('#large').setInputFiles('test-results/quest.zip');
    for (const low of ['no','yes']) {
      await page.locator('#large').evaluate((input,value)=>input.dataset.low=value,low);
      const count = Number(low==='no' ? process.env.NATIVE_COUNT || 31 : process.env.LOW_COUNT || 31);
      console.log('Quest ZIP, lower memory '+low,await page.evaluate(exerciseSession,count));
    }
    await page.locator('#large').evaluate(input=>input.remove());
  }
  if (process.env.STRESS) console.log('Navigation stress', await page.evaluate(exerciseSession,Number(process.env.STRESS)));
  const entry=await browser.newPage();
  const entryRequests=[];
  entry.on('pageerror',e=>errors.push(e.message));
  entry.on('request',r=>{
    requests.push([r.method(),r.url()]);
    if (/^https?:/.test(r.url())) entryRequests.push(r.url());
  });
  await entry.addInitScript(installRuntime);
  let shown;
  const firstPhoto=new Promise(resolve=>{shown=resolve;});
  entry.on('console',msg=>{if(msg.text().includes('Original / decoded')) shown();});
  await entry.goto(url);
  await entry.getByText(/Ready for VR/).waitFor({timeout:10000});
  for (const file of ['jpeg.wasm','inputs.bin','decoder-source.js','zip.js'])
    assert.equal(entryRequests.filter(path=>path.endsWith('/vendor/'+file)).length,1,file);
  const pageLoadCount=entryRequests.length;
  await entry.context().setOffline(true);
  await entry.locator('#media').setInputFiles([files[1]]);
  await entry.locator('#enter').click({timeout:5000});
  await Promise.race([firstPhoto,entry.waitForTimeout(8000)]);
  assert.equal(await entry.evaluate(()=>window.entryDistance),-3.6);
  await entry.evaluate(()=>window.finishEntry());
  await entry.locator('#timing summary').click({timeout:3000});
  const timings=await entry.locator('#timing').innerText();
  assert.match(timings,/Remaining header checks/);
  assert.doesNotMatch(timings,/NaN|undefined/);
  console.log('Simulated entry',timings);
  await entry.locator('#enter').click();
  await entry.waitForTimeout(300);
  await entry.evaluate(()=>window.finishEntry());
  await entry.locator('#timing summary').waitFor({timeout:3000});
  assert.deepEqual(entryRequests.slice(pageLoadCount),[],'Network work after page was ready');
  console.log('Offline ZIP selection, entry and re-entry passed, no HTTP requests after ready');
  assert.deepEqual(errors,[]);
  for(const [method,request] of requests) {
    assert.equal(method,'GET');
    assert.ok((request.startsWith(origin+'/stereo-webxr') || request.startsWith('blob:'+origin+'/')) && !request.includes('private-'),request);
  }
  console.log('Passed desktop and mobile, mixed selection, worker decode, WebGL pixel comparison,',requests.length,'local viewer GETs only');
} finally { await browser.close(); }
