import { createScratch } from './jpeg-core.js';

let scan, recycled, limits;
self.onmessage = ({ data: { input, module, plan, recycle, crc } }) => {
  if (recycle) { recycled = recycle; return; }
  try {
    if (plan) {
      scan = createScratch(module,plan);
      limits = plan.limits;
      recycled = new ArrayBuffer(plan.outputBytes);
      self.postMessage({ready:true,outputBytes:recycled.byteLength});
      return;
    }
    const result = scan(input,limits,recycled,false,crc);
    recycled = null;
    result.input = input.buffer;
    self.postMessage(result,[result.pixels,input.buffer]);
  } catch (error) {
    // Keep both allocations on a bad JPEG. The next scan rewinds the arena.
    self.postMessage({error:error.message,input:input?.buffer},input ? [input.buffer] : []);
  }
};
