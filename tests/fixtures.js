import jpeg from 'jpeg-js';
import { BlobWriter, BlobReader, ZipWriter } from '@zip.js/zip.js';

export function photo(name = 'image.jpg', width = 64, height = 32, lines = false) {
  const data = Buffer.alloc(width*height*4);
  for (let i = 0; i < data.length; i += 4) {
    const x = i/4 % width;
    data[i+(x < width/2 ? 0 : 2)] = !lines || ((x+Math.floor(i/4/width))%3) ? 255 : 0;
    data[i+3] = 255;
  }
  return new File([jpeg.encode({data,width,height}, 100).data], name);
}

export async function archive(names, options = {}, file = photo(), name = 'album.zip') {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false, ...options });
  for (const path of names) await writer.add(path, new BlobReader(file));
  return new File([await writer.close()], name);
}
