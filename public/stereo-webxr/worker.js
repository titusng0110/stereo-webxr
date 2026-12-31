import { createScratch } from './decode.js';

let scan, recycled;
self.onmessage = async ({ data: { blob, input, module, limits, recycle } }) => {
  if (recycle) {
    recycled = recycle;
    return;
  }
  try {
    const bytes = input ?? new Uint8Array(await blob.arrayBuffer());
    scan ??= createScratch(module);
    let result;
    try {
      result = scan(bytes, limits, recycled);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      scan = createScratch(module);
      result = scan(bytes, limits, recycled, true);
    }
    recycled = null;
    const transfer = [result.pixels];
    if (input) {
      result.input = input.buffer;
      transfer.push(input.buffer);
    }
    self.postMessage(result, transfer);
  } catch (error) {
    scan = recycled = null;
    self.postMessage({ error: error.message });
  }
};
