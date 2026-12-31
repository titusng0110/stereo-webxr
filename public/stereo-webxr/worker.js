import { decode } from './decode.js';

self.onmessage = async ({ data: { blob, module, limits } }) => {
  try {
    const result = decode(await blob.arrayBuffer(), module, limits);
    self.postMessage(result, [result.pixels]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
