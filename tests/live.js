import { strict as assert } from 'node:assert';
import { readdir, readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { get } from 'node:https';

const base = 'https://titusng.net/stereo-webxr';
const mime = {
  '.html': 'text/html', '.js': /^(application|text)\/javascript$/, '.css':'text/css',
  '.bin':'application/octet-stream', '.wasm':'application/wasm', '.svg':'image/svg+xml', '.txt':'text/plain',
};
function request(url) {
  return new Promise((resolve,reject)=>{
    const options = process.env.CF_EDGE ? {lookup:(_,opts,cb)=>{
      const address = process.env.CF_EDGE;
      if (opts.all) cb(null,[{address,family:4}]);
      else cb(null,address,4);
    }} : {};
    get(url,options,response=>{
      const chunks = [];
      response.on('data',chunk=>chunks.push(chunk));
      response.on('end',()=>resolve({
        status:response.statusCode, headers:response.headers, bytes:Buffer.concat(chunks),
      }));
      response.on('error',reject);
    }).on('error',reject).setTimeout(30000,function(){this.destroy(Error('Timeout'));});
  });
}
const redirect = await request(base);
assert.ok([301,302,307,308].includes(redirect.status),'Expected directory redirect, got '+redirect.status);
assert.equal(new URL(redirect.headers.location,base).href,base+'/');
console.log(base,redirect.status,redirect.headers.location);
const dir = 'public/stereo-webxr/';
for(const file of await readdir(dir,{recursive:true,withFileTypes:true})) {
  if(!file.isFile()||file.name.startsWith('.')) continue;
  const name = file.parentPath.replace(/\/$/,'')+'/'+file.name;
  const relative = name.slice(dir.length);
  const {status,headers,bytes} = await request(base+'/'+(relative==='index.html'?'':relative));
  const type = headers['content-type']?.split(';')[0];
  console.log(relative,status,type,bytes.length);
  assert.equal(status,200);
  const expected = mime[extname(name)];
  if(expected instanceof RegExp) assert.match(type,expected);
  else assert.equal(type,expected);
  assert.ok((await readFile(name)).equals(bytes),'Byte mismatch for '+name);
}
for (const suffix of ['/','/robots.txt','/stereo-webxr-other']) {
  const response = await request(new URL(suffix,base));
  console.log(suffix,response.status);
  assert.ok(!response.bytes.includes('Add SBS photos or ZIPs'));
}
