import { copyFile } from 'node:fs/promises';

const files = {
  'index-native.min.js': 'zip.js',
  'dist/zip-web-worker-native.js': 'zip-worker.js',
  'LICENSE': 'zip-LICENSE.txt',
};
for (const [src, dest] of Object.entries(files)) {
  await copyFile('node_modules/@zip.js/zip.js/' + src, 'public/stereo-webxr/vendor/' + dest);
}
