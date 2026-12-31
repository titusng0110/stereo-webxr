// Exercise the actual overlay path with synthetic poses. Reconstruct the bind
// pose from inverse binds so the test is independent of joint enumeration order.
export async function exerciseInputs() {
  const {inputVisuals,multiply}=await import('./inputs.js');
  const {renderer}=await import('./gl.js');
  const {createPanels,handRay}=await import('./geometry.js');
  const check=(v,m)=>{if(!v)throw Error(m);};
  const bytes=await (await fetch('./vendor/inputs.bin')).arrayBuffer();
  const size=new DataView(bytes).getUint32(0,true), start=Math.ceil(size/4)*4+4;
  const {models}=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,4,size)));
  const gl=document.createElement('canvas').getContext('webgl2');
  const live={};
  for (const type of ['Texture','Buffer','VertexArray','Program','Renderbuffer','Framebuffer']) {
    const create=gl['create'+type].bind(gl), remove=gl['delete'+type].bind(gl);
    live[type]=0;
    gl['create'+type]=(...args)=>{live[type]++;return create(...args);};
    gl['delete'+type]=resource=>{if(resource)live[type]--;remove(resource);};
  }
  const draw=renderer(gl);
  const inputs=await inputVisuals(gl,new AbortController().signal);
  const w=800,h=460, texture=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,w*2,h);
  const subs=[0,w].map(x=>({colorTexture:texture,viewport:{x,y:0,width:w,height:h}}));
  const out=gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER,out);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  const identity=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const proj=identity.slice();
  proj[0]=4.6;proj[5]=8;proj[10]=-1;
  const views=[-.01,.01].map(x=>{
    const matrix=identity.slice();matrix[12]=x;
    return {projectionMatrix:proj,transform:{inverse:{matrix}}};
  });
  const hands=[],pads=[];
  for (const m of models) {
    const source={handedness:m.side,targetRayMode:'tracked-pointer'};
    const x=m.side==='left'?-.11:.11;
    if (m.names) {
      const inv=new Float32Array(bytes,start+m.bind[0],400);
      const sign=m.side==='left'?-1:1;
      const root=new Float32Array([0,0,sign,0,0,-1,0,0,sign,0,0,0,x,-.032,-.48,1]);
      source.hand=new Map();
      for (let i=0;i<25;i++) {
        const a=inv.subarray(16*i,16*i+16);
        const b=identity.slice(),world=identity.slice();
        for (let j=0;j<3;j++) {
          for(let k=0;k<3;k++) b[4*j+k]=a[4*k+j];
          b[12+j]=-(a[4*j]*a[12]+a[4*j+1]*a[13]+a[4*j+2]*a[14]);
        }
        multiply(world,0,root,0,b,0);
        source.hand.set(m.names[i],world);
      }
      hands.push(source);
    } else {
      const c=Math.cos(1.36),s=Math.sin(1.36);
      source.gripSpace=new Float32Array([1,0,0,0,0,c,s,0,0,-s,c,0,x,-.006,-.46,1]);
      source.gamepad={buttons:Array.from({length:6},()=>({value:0})),axes:[0,0,0,0]};
      pads.push(source);
    }
  }
  const frame={
    fillPoses(spaces,base,dst) {spaces.forEach((mat,i)=>dst.set(mat,i*16));return true;},
    getPose:matrix=>({transform:{matrix}}),
  };
  const panel=identity.slice(); panel[14]=-.9;
  function capture(sources,time,active=false,withRays=false) {
    const aimed=active?sources[0]:null;
    const hit=active?{x:0,y:.10,panel:{matrix:panel}}:null;
    const rays={};
    if (withRays) for (const source of sources) {
      const matrix=new Float32Array(16);
      const distal=source.hand.get('index-finger-phalanx-distal');
      const tip=source.hand.get('index-finger-tip');
      check(handRay(matrix,distal,tip),'Missing hand ray');
      rays[source.handedness]={source,matrix,hit:source===aimed?hit:null};
    }
    inputs.update(frame,{},sources,time,aimed,hit,panel,new Set([aimed]),rays);
    draw.controls(views,subs,createPanels(1),hit,0,{},null,inputs);
    const pixels=new Uint8Array(2*w*h*4);
    gl.bindFramebuffer(gl.FRAMEBUFFER,out);
    gl.readPixels(0,0,w*2,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    check(!gl.getError(),'GL model draw failed');
    return pixels;
  }
  const preview=document.createElement('canvas');
  preview.width=w;preview.height=h*2;
  const ctx=preview.getContext('2d');
  function row(pixels,y) {
    for (let eye=0;eye<2;eye++) for (let half=0;half<2;half++) {
      let count=0;
      for(let j=0;j<h;j++) for(let i=0;i<w/2;i++)
        if (pixels[(j*w*2+eye*w+half*w/2+i)*4+3]) count++;
      check(count>1500,'Missing tracked input in eye '+eye+' side '+half);
    }
    const image=ctx.createImageData(w,h);
    for(let j=0;j<h;j++) image.data.set(pixels.subarray((h-j-1)*w*8,(h-j-1)*w*8+w*4),j*w*4);
    ctx.putImageData(image,0,y);
  }
  // Inspect actual beam origins submitted to the shader in each eye.
  const origins=[];
  const uniform3fv=gl.uniform3fv.bind(gl);
  gl.uniform3fv=(location,value)=>{
    origins.push(Array.from(value));
    uniform3fv(location,value);
  };
  const initial=capture(hands,0);
  row(initial,0);
  const guide=capture(hands,10,false,true);
  gl.uniform3fv=uniform3fv;
  check(origins.length===8,'Expected origin and endpoint for both hands and eyes');
  for (let i=0;i<4;i++) {
    const source=hands[i%2];
    const tip=source.hand.get('index-finger-tip');
    const distal=source.hand.get('index-finger-phalanx-distal');
    const direction=origins[i*2].map((v,j)=>v-distal[12+j]);
    for (let j=0;j<3;j++) {
      check(origins[i*2][j]===tip[12+j],'Beam did not start at the index fingertip');
      const expected=tip[12+j]+.75*direction[j]/Math.hypot(...direction);
      check(Math.abs(origins[i*2+1][j]-expected)<1e-5,'Beam diverged from index direction');
    }
  }
  for (let eye=0;eye<2;eye++) {
    let extra=0;
    for (let y=0;y<h;y++) for(let x=eye*w;x<(eye+1)*w;x++) {
      const a=(y*2*w+x)*4+3;
      if (!initial[a] && guide[a]) extra++;
    }
    check(extra>20,'No aiming beam between panels in eye '+eye);
  }
  hands[0].hand.get('index-finger-tip')[12]+=.015;
  hands[0].hand.get('index-finger-phalanx-distal')[12]+=.015;
  check(capture(hands,100).some((v,i)=>v!==initial[i]),'Finger did not move');
  check(capture(hands,150,true,true).some((v,i)=>v!==initial[i]),'Pinch or beam missing');
  check(!capture(hands,4000,false,true).some(Boolean),'Idle hands and beams should fade');
  hands[0].hand.get('index-finger-phalanx-distal')[12]-=.006;
  check(capture(hands,4020,false,true).some(Boolean),'Changing finger direction did not wake the beam');
  const controllers=capture(pads,4100);
  row(controllers,h);
  pads[1].gamepad.axes[2]=.8;
  pads[0].gamepad.buttons[0].value=1;
  check(capture(pads,4120).some((v,i)=>v!==controllers[i]),'Controller not articulated');
  check(!capture([],4200).some(Boolean),'Tracking lost');
  draw.destroy();inputs.destroy();gl.deleteTexture(texture);gl.deleteFramebuffer(out);
  check(Object.values(live).every(n=>!n),'Input resource leak '+JSON.stringify(live));
  return preview.toDataURL().split(',')[1];
}
