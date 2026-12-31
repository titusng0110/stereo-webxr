// All geometry, joint palettes, VAOs and textures live for one XR session.
// Model data is prepared by scripts/build-inputs.js, never loaded from a CDN.
import { program } from './gl.js';

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 texcoord;
layout(location=3) in vec4 joints;
layout(location=4) in vec4 weights;
uniform mat4 bones[25], view, projection;
uniform bool hand, beam;
uniform vec3 origin, target;
out vec3 N, V;
out vec2 uv;
out float tips;
void main() {
  if (beam) {
    vec3 a = (view * vec4(origin,1.)).xyz;
    vec3 b = (view * vec4(target,1.)).xyz;
    vec3 p = gl_VertexID < 2 ? a : b;
    vec3 across = cross(a,b);
    float radius = hand ? max(.0012, -.0016*p.z) : .00095;
    p += (gl_VertexID % 2 == 0 ? -1. : 1.) * radius * across / max(length(across), .00001);
    gl_Position = projection * vec4(p,1.);
    return;
  }
  ivec4 i = ivec4(joints);
  mat4 skin = bones[i.x];
  tips = 0.;
  if (hand) {
    vec4 w = weights / max(dot(weights,vec4(1.)),.001);
    skin = skin*w.x + bones[i.y]*w.y + bones[i.z]*w.z + bones[i.w]*w.w;
    // The build maps these two joints to their actual left/right indices.
    tips = texcoord.x;
  }
  vec4 p = view * skin * vec4(position,1.);
  N = mat3(view)*mat3(skin)*normal;
  V = -p.xyz;
  uv = texcoord;
  gl_Position = projection * p;
}`;

const fragment = `#version 300 es
precision highp float;
in vec3 N,V;
in vec2 uv;
in float tips;
uniform sampler2D base;
uniform float alpha, pinch;
uniform bool hand, beam;
out vec4 color;
void main() {
  vec3 mint = vec3(.48,1.,.82);
  if (beam) { color = vec4(mint,1.) * .66 * alpha; return; }
  vec3 n=normalize(N), v=normalize(V);
  vec3 light=normalize(vec3(-.35,.84,.48));
  float edge=pow(1.-abs(dot(n,v)),3.);
  float diffuse=max(dot(n,light),0.);
  float spec=pow(max(dot(n,normalize(light+v)),0.),22.);
  vec3 rgb;
  if (hand) {
    // Warm skin, with softer wrap lighting on the sides of the fingers.
    float warmth = smoothstep(-.42,1.,dot(n,light));
    rgb = mix(vec3(.565,.315,.225),vec3(.985,.775,.615),warmth)
        + edge*vec3(.14,.073,.046);
    rgb = mix(rgb,mint,clamp(tips*pinch,0.,1.));
  } else {
    rgb = texture(base,uv).rgb*(.54+.48*diffuse) + .12*edge*mint;
  }
  color = vec4(rgb + .13*spec, 1.) * alpha;
}`;

// Column-major multiplication. Output may alias the right matrix.
export function multiply(out,offset,a,ai,b,bi) {
  for(let j=0;j<16;j+=4) {
    const x=b[bi+j],y=b[bi+j+1],z=b[bi+j+2],w=b[bi+j+3];
    for(let i=0;i<4;i++) {
      const k=ai+i;
      out[offset+j+i]=a[k]*x+a[k+4]*y+a[k+8]*z+a[k+12]*w;
    }
  }
}

// Local glTF transform with normalized shortest-path quaternion interpolation.
function localMatrix(out,{pose:p,end:q=p,action},pad) {
  const t = action===undefined ? 0 : action<0 ? ((pad?.axes?.[-action]??0)+1)*.5 :
    (pad?.buttons?.[action]?.value ?? 0);
  const s=1-t, r=(p[3]*q[3]+p[4]*q[4]+p[5]*q[5]+p[6]*q[6])<0?-t:t;
  let x=p[3]*s+q[3]*r, y=p[4]*s+q[4]*r, z=p[5]*s+q[5]*r, w=p[6]*s+q[6]*r;
  const inv=1/Math.hypot(x,y,z,w);
  x*=inv; y*=inv; z*=inv; w*=inv;
  out[0]=(1-2*(y*y+z*z))*p[7]; out[1]=2*(x*y+w*z)*p[7]; out[2]=2*(x*z-w*y)*p[7]; out[3]=0;
  out[4]=2*(x*y-w*z)*p[8]; out[5]=(1-2*(x*x+z*z))*p[8]; out[6]=2*(y*z+w*x)*p[8]; out[7]=0;
  out[8]=2*(x*z+w*y)*p[9]; out[9]=2*(y*z-w*x)*p[9]; out[10]=(1-2*(x*x+y*y))*p[9]; out[11]=0;
  out[12]=p[0]*s+q[0]*t; out[13]=p[1]*s+q[1]*t; out[14]=p[2]*s+q[2]*t; out[15]=1;
}

function controllerPose(m,frame,source,space) {
  if (!source.gripSpace) return false;
  const grip=frame.getPose(source.gripSpace,space);
  if (!grip) return false;
  m.reference.set(grip.transform.matrix);
  for (let i=0;i<m.rig.length;i++) {
    const chain=m.rig[i];
    let parent=m.reference;
    for (let j=0;j<chain.length;j++) {
      localMatrix(m.local,chain[j],source.gamepad);
      const dst=j%2?m.b:m.a;
      multiply(dst,0,parent,0,m.local,0);
      parent=dst;
    }
    m.palette.set(parent,i*16);
  }
  return true;
}

function handPose(m,frame,source,space) {
  if (!source.hand?.get) return false;
  if (source!==m.source) {
    for (let i=0;i<25;i++) {
      const joint=source.hand.get(m.names[i]);
      if (!joint) return false;
      m.spaces[i]=joint;
    }
  }
  if (frame.fillPoses) {
    if (!frame.fillPoses(m.spaces,space,m.poses)) return false;
  } else {
    for (let i=0;i<25;i++) {
      const pose=frame.getJointPose(m.spaces[i],space);
      if (!pose) return false;
      m.poses.set(pose.transform.matrix,i*16);
    }
  }
  for(let j=0;j<400;j+=16) {
    if (!Number.isFinite(m.poses[j+12])) return false;
    multiply(m.palette,j,m.poses,j,m.inverse,j);
  }
  m.reference.set(m.wrist);
  return true;
}

function createModel(gl,data,bytes,offset,bitmap) {
  const m={...data,vao:gl.createVertexArray(),vbo:gl.createBuffer(),ibo:gl.createBuffer(),
    palette:new Float32Array(16*(data.names?25:data.rig.length)),
    reference:new Float32Array(16),last:new Float32Array(16),origin:new Float32Array(3),
    target:new Float32Array(3),alpha:0};
  gl.bindVertexArray(m.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER,m.vbo);
  gl.bufferData(gl.ARRAY_BUFFER,new Uint8Array(bytes,offset+data.vertices[0],data.vertices[1]),gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,m.ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint8Array(bytes,offset+data.indices[0],data.indices[1]),gl.STATIC_DRAW);
  m.count=data.indices[1]/2;
  function attr(i,n,type,normalized,start) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i,n,type,normalized,32,start);
  }
  attr(0,3,gl.FLOAT,false,0);
  attr(1,3,gl.BYTE,true,12);
  attr(2,2,gl.FLOAT,false,16);
  attr(3,4,gl.UNSIGNED_BYTE,false,24);
  attr(4,4,gl.UNSIGNED_BYTE,true,28);
  if (m.names) {
    m.poses=new Float32Array(400);
    m.inverse=new Float32Array(bytes,offset+m.bind[0],400).slice();
    m.spaces=new Array(25);
    const wrist=16*m.names.indexOf('wrist');
    m.wrist=m.poses.subarray(wrist,wrist+16);
    m.tip=m.poses.subarray(16*m.names.indexOf('index-finger-tip')+12);
    m.thumb=m.poses.subarray(16*m.names.indexOf('thumb-tip')+12);
    m.lastAim=new Float32Array(3);
  } else {
    m.local=new Float32Array(16);
    m.a=new Float32Array(16);
    m.b=new Float32Array(16);
    m.texture=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,m.texture);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  }
  return m;
}

let packageBytes;
export function preloadModels() {
  // Page lifetime: immutable geometry bytes only. Keep the session signal
  // out of this shared fetch so an early exit cannot cancel a later entry.
  return packageBytes ??= fetch(new URL('./vendor/inputs.bin',import.meta.url)).then(response=>{
    if (!response.ok) throw Error('Input model download failed');
    return response.arrayBuffer();
  });
}

export async function inputVisuals(gl,signal) {
  const bytes=await preloadModels();
  signal.throwIfAborted();
  const size=new DataView(bytes).getUint32(0,true), offset=4+Math.ceil(size/4)*4;
  const meta=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,4,size)));
  if (meta.version!==1) throw Error('Unsupported input model version');
  const bitmaps=[];
  const models=[];
  let shader;
  function destroy() {
    for (const m of models) {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
      gl.deleteBuffer(m.ibo);
      if (m.texture) gl.deleteTexture(m.texture);
    }
    models.length=0;
    if (shader) gl.deleteProgram(shader);
  }
  try {
    for(const m of meta.models) {
      if (m.image) {
        const png=new Uint8Array(bytes,offset+m.image[0],m.image[1]);
        bitmaps.push(await createImageBitmap(new Blob([png],{type:'image/png'})));
      } else bitmaps.push(null);
    }
    signal.throwIfAborted();
    shader=program(gl,vertex,fragment);
    for (let i=0;i<meta.models.length;i++)
      models.push(createModel(gl,meta.models[i],bytes,offset,bitmaps[i]));
    if (gl.getError()) throw Error('Input model upload failed');
  } catch (error) {
    destroy();
    throw error;
  } finally {
    for (const image of bitmaps) image?.close();
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER,null);
    gl.bindTexture(gl.TEXTURE_2D,null);
  }
  const u={};
  for (const key of ['projection','view','bones','origin','target','alpha','pinch','hand','beam'])
    u[key]=gl.getUniformLocation(shader,key==='bones'?'bones[0]':key);
  const fallback=models.find(m=>m.texture).texture;
  let visible=false;
  return {
    destroy,
    get visible(){return visible;},
    update(frame,space,sources,now,aimed,hit,panelMatrix,pinches,handRays) {
      visible=false;
      for (const m of models) {
        m.alpha=0;
        let source;
        for (const s of sources) {
          if (s.handedness===m.side && s.targetRayMode==='tracked-pointer' &&
              !!s.hand===!!m.names) { source=s; break; }
        }
        if (!source || !(m.names ? handPose(m,frame,source,space) : controllerPose(m,frame,source,space))) {
          m.source=null;
          continue;
        }
        const r=m.reference, p=m.last;
        const ray=m.names && handRays?.[m.side];
        const tracked=ray?.source===source;
        const point=m.names ? (tracked ? ray.hit : null) : (source===aimed ? hit : null);
        m.beam=tracked || !!point;
        m.pinch=m.names && pinches.has(source)?1:0;
        let moved=m.source!==source || point || m.pinch ||
          Math.abs(r[12]-p[12])+Math.abs(r[13]-p[13])+Math.abs(r[14]-p[14])>.009;
        for (let j=0;!moved && j<11;j++) moved=Math.abs(r[j]-p[j])>.05;
        if (m.names) {
          const d=Math.hypot(m.tip[0]-m.thumb[0],m.tip[1]-m.thumb[1],m.tip[2]-m.thumb[2]);
          if (Math.abs(d-m.lastGap)>.006) moved=true;
          // A finger can change aim even with a stationary wrist.
          if (tracked) {
            for (let j=0;j<3;j++) if (Math.abs(ray.matrix[8+j]-m.lastAim[j])>.06) moved=true;
            if (moved) for (let j=0;j<3;j++) m.lastAim[j]=ray.matrix[8+j];
          }
          if (moved) m.lastGap=d;
        } else if (source.gamepad) {
          for (let j=0;j<source.gamepad.buttons.length;j++)
            if (source.gamepad.buttons[j]?.pressed) { moved=true; break; }
        }
        if (moved) { p.set(r); m.active=now; }
        m.source=source;
        m.alpha=Math.min(1,Math.max(0,(3000-(now-m.active))/700))*(m.names ? .82 : 1);
        if (!m.alpha) continue;
        visible=true;
        if (m.beam) {
          const matrix=point?.panel?.matrix ?? panelMatrix;
          for(let j=0;j<3;j++) {
            m.origin[j]=tracked ? ray.matrix[12+j] : r[12+j]-.055*r[8+j];
            // Let a moving hand show where it's aiming even between panels.
            m.target[j]=point
              ? matrix[12+j]+matrix[j]*point.x+matrix[4+j]*point.y
              : m.origin[j]-.75*ray.matrix[8+j];
          }
        }
      }
    },
    draw(xrView) {
      gl.useProgram(shader);
      gl.uniformMatrix4fv(u.view,false,xrView.transform.inverse.matrix);
      gl.uniformMatrix4fv(u.projection,false,xrView.projectionMatrix);
      for(const m of models) {
        if (!m.alpha) continue;
        gl.bindVertexArray(m.vao);
        gl.bindTexture(gl.TEXTURE_2D,m.texture??fallback);
        gl.uniform1i(u.beam,0);
        gl.uniform1i(u.hand,m.names?1:0);
        gl.uniform1f(u.alpha,m.alpha);
        gl.uniform1f(u.pinch,m.pinch);
        gl.uniformMatrix4fv(u.bones,false,m.palette);
        // Only blend the nearest surface. Otherwise back faces that happen
        // to be drawn first leave irregular dark patches on translucent hands.
        if (m.alpha < 1) {
          gl.colorMask(false,false,false,false);
          gl.drawElements(gl.TRIANGLES,m.count,gl.UNSIGNED_SHORT,0);
          gl.colorMask(true,true,true,true);
          gl.depthFunc(gl.EQUAL);
        }
        gl.drawElements(gl.TRIANGLES,m.count,gl.UNSIGNED_SHORT,0);
        if (m.alpha < 1) gl.depthFunc(gl.LESS);
        if (m.beam) {
          gl.uniform1i(u.beam,1);
          gl.uniform3fv(u.origin,m.origin);
          gl.uniform3fv(u.target,m.target);
          gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
        }
      }
      gl.bindVertexArray(null);
    },
  };
}
