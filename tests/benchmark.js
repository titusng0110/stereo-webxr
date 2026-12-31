// Run after tests/large.py. Supply an older wasm as the first argument to
// compare timings and require identical output for every byte of both eyes.
import { readFileSync } from 'node:fs';
import { createScratch, inspectJPEG, sessionPlan } from '../public/stereo-webxr/decode.js';

const files = [...process.argv.slice(2), 'public/stereo-webxr/vendor/jpeg.wasm'];
const modules = files.map(path=>new WebAssembly.Module(readFileSync(path)));
for (const [file,limit] of [['12000-4000',16384],['12000-4000',4096],['16000-6000',16384]]) {
  const jpg = Uint8Array.from(readFileSync('test-results/'+file+'.jpg'));
  const plan = sessionPlan([{bytes:jpg.byteLength,header:inspectJPEG(jpg.buffer)}],[limit,limit]);
  const jobs = modules.map(mod=>({scan:createScratch(mod,plan),out:new ArrayBuffer(plan.outputBytes),times:[]}));
  for (let i=0;i<5;i++) for (const {scan,out,times} of jobs) {
    const t=performance.now();
    scan(jpg,plan.limits,out);
    times.push(Math.round(performance.now()-t));
  }
  for(const job of jobs.slice(1)) {
    if (!Buffer.from(job.out).equals(Buffer.from(jobs[0].out))) throw Error('Pixel difference');
  }
  console.log(file,limit,jobs.map(({times},i)=>{
    const sorted=times.slice(1).sort((a,b)=>a-b);
    return {module:files[i],times,median:(sorted[1]+sorted[2])/2};
  }));
}
