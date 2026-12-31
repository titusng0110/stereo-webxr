// Convert only the four pinned WebXR assets. No general glTF loader is shipped.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';

const revision = 'f4992299601614adbfefd398dc8e281556bb7444';
const url = 'https://raw.githubusercontent.com/immersive-web/webxr-input-profiles/'+revision+'/packages/assets/';
const hashes = {
  'LICENSE.md':'0ef0c87e8ffdd0681f332dc3b39f284dee2166d1f853fabc3853884fe81a6f30',
  'generic-hand-left.glb':'bc67783144944ea1cda54d9247885825ea5fb9d4651469fe7d00be517a5c2b87',
  'generic-hand-right.glb':'291790c14f7f88a7f9bd35330c47392ed8e8d395ae6728f4bb7089f1bc1f2b96',
  'meta-quest-touch-plus-left.glb':'41a35b80221398d37029cbfaa9e39084ccd43e0206be72a5e8460f52e7882cb4',
  'meta-quest-touch-plus-right.glb':'5126d638fb1d03e05d16d8eec3b31b9588df88eaa8b42cc21b857fac3bd44916',
};
async function source(name,path=name) {
  const bytes = process.env.INPUT_CACHE ? await readFile(process.env.INPUT_CACHE+'/'+name) :
    Buffer.from(await (await fetch(url+path)).arrayBuffer());
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hashes[name],name);
  return bytes;
}

function smallTexture(bytes) {
  const {width,height,data}=PNG.sync.read(bytes);
  assert.equal(width,2048); assert.equal(height,2048);
  const out=new PNG({width:512,height:512});
  for(let y=0;y<512;y++) for(let x=0;x<512;x++) for(let c=0;c<4;c++) {
    let sum=0;
    for(let j=0;j<4;j++) for(let i=0;i<4;i++) sum+=data[((4*y+j)*width+4*x+i)*4+c];
    out.data[4*(y*512+x)+c]=Math.round(sum/16);
  }
  return PNG.sync.write(out);
}

const parts=[], models=[];
let length=0;
function append(bytes) {
  const start=length, pad=(4-bytes.length%4)%4;
  parts.push(bytes,Buffer.alloc(pad));
  length+=bytes.length+pad;
  return [start,bytes.length];
}
const actions = {a_button:4,x_button:4,b_button:5,y_button:5,
  xr_standard_trigger:0,xr_standard_squeeze:1,xr_standard_thumbstick:3,
  xr_standard_thumbstick_xaxis:-2,xr_standard_thumbstick_yaxis:-3};
const pose = n => [...(n.translation??[0,0,0]),...(n.rotation??[0,0,0,1]),...(n.scale??[1,1,1])];

for (const side of ['left','right']) for(const kind of ['hand','controller']) {
  const profile=kind==='hand'?'generic-hand':'meta-quest-touch-plus';
  const file=await source(profile+'-'+side+'.glb','profiles/'+profile+'/'+side+'.glb');
  const size=file.readUInt32LE(12);
  const {nodes,meshes,skins,accessors,bufferViews,images}=JSON.parse(file.subarray(20,20+size));
  function data(i) {
    const view=bufferViews[i];
    assert.ok(!view.byteStride);
    return file.subarray(28+size+view.byteOffset,28+size+view.byteOffset+view.byteLength);
  }
  function values(i) {
    const a=accessors[i], bytes=data(a.bufferView);
    assert.ok(!a.byteOffset);
    const Type={5126:Float32Array,5123:Uint16Array,5121:Uint8Array}[a.componentType];
    return new Type(bytes.buffer,bytes.byteOffset,bytes.byteLength/Type.BYTES_PER_ELEMENT);
  }
  const model={kind,side};
  if (skins) {
    model.names=skins[0].joints.map(j=>nodes[j].name);
    assert.equal(new Set(model.names).size,25);
    model.bind=append(data(accessors[skins[0].inverseBindMatrices].bufferView));
  } else {
    model.image=append(smallTexture(data(images[0].bufferView)));
    model.rig=[];
  }
  const vertices=[],indices=[];
  let base=0;
  for(const node of nodes.filter(n=>n.mesh!==undefined)) {
    const [primitive]=meshes[node.mesh].primitives;
    const a=primitive.attributes;
    const xyz=values(a.POSITION),normals=values(a.NORMAL),uv=values(a.TEXCOORD_0);
    const joints=skins && values(a.JOINTS_0), weights=skins && values(a.WEIGHTS_0);
    const part=vertices.length;
    if (!skins) {
      const chain=[{pose:pose(node)}];
      let parent=node;
      while((parent=nodes.find(n=>n.children?.includes(nodes.indexOf(parent)))) && parent.name!=='root') {
        const key=parent.name.replace(/_pressed_value$/,'');
        assert.ok(Object.hasOwn(actions,key),key);
        const endpoint=suffix=>pose(nodes.find(n=>n.name===key+'_pressed_'+suffix));
        chain.unshift({action:actions[key],pose:endpoint('min'),end:endpoint('max')});
      }
      model.rig.push(chain);
    }
    const count=xyz.length/3;
    // Aligned 32-byte vertex: position, signed normal, UV, joints, weights.
    const packed=Buffer.alloc(32*count);
    for(let i=0;i<count;i++) {
      const offset=32*i;
      for(let c=0;c<3;c++) {
        packed.writeFloatLE(xyz[3*i+c],offset+4*c);
        packed.writeInt8(Math.round(127*normals[3*i+c]),offset+12+c);
      }
      for(let c=0;c<2;c++) packed.writeFloatLE(uv[2*i+c],offset+16+4*c);
      if (skins) {
        let tip=0;
        for(let c=0;c<4;c++) {
          const joint=joints[4*i+c], weight=weights[4*i+c];
          packed[offset+24+c]=joint;
          packed[offset+28+c]=Math.round(255*weight);
          if (/^(thumb|index-finger)-(tip|phalanx-distal)$/.test(model.names[joint])) tip+=weight;
        }
        packed.writeFloatLE(tip,offset+16);
      } else {
        packed[offset+24]=part;
        packed[offset+28]=255;
      }
    }
    vertices.push(packed);
    for(const i of values(primitive.indices)) indices.push(i+base);
    base+=count;
  }
  assert.ok(base<65536);
  model.vertices=append(Buffer.concat(vertices));
  model.indices=append(Buffer.from(Uint16Array.from(indices).buffer));
  models.push(model);
  console.log(kind,side,base,'vertices',indices.length/3,'triangles');
}
const header=Buffer.from(JSON.stringify({version:1,models}));
const start=Buffer.alloc(4);
start.writeUInt32LE(header.length);
const out='public/stereo-webxr/vendor/';
await writeFile(out+'inputs.bin',Buffer.concat([start,header,Buffer.alloc((4-header.length%4)%4),...parts]));
await writeFile(out+'inputs-LICENSE.txt','WebXR Input Profiles, generic-hand and meta-quest-touch-plus\n'+url+'\n\n'+await source('LICENSE.md'));
