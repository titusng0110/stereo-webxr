// Render a perspective preview with the real control shader. The synthetic
// chart stands in for the compositor's separate stereo layer, using one eye.
export async function layoutPreview(chart) {
  const {createPanels,positionPanels,capture,center,screenSize} = await import('./geometry.js');
  const {renderer}=await import('./gl.js');
  const w=1240,h=1000,f=750,cx=445,cy=325,d=3.8;
  const identity=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const anchor=capture({matrix:identity});
  const panels=createPanels(40);
  const visible=screenSize(2048,1024);
  positionPanels(panels,anchor,identity,center(anchor,d),visible);
  const projectionMatrix=new Float32Array([
    2*f/w,0,0,0, 0,2*f/h,0,0, 1-2*cx/w,2*cy/h-1,-1,-1, 0,0,-.1,0,
  ]);
  const views=[{projectionMatrix,transform:{inverse:{matrix:identity}}}];
  const gl=document.createElement('canvas').getContext('webgl2');
  const draw=renderer(gl);
  const texture=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,w,h);
  const sub={colorTexture:texture,viewport:{x:0,y:0,width:w,height:h}};
  draw.controls(views,[sub],panels,null,1,{panels,total:40,cursor:16,dm:38},null);
  const fbo=gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
  const pixels=new Uint8Array(w*h*4);
  gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
  const overlay=document.createElement('canvas');
  overlay.width=w; overlay.height=h;
  const ctx=overlay.getContext('2d'), image=ctx.createImageData(w,h);
  for (let y=0;y<h;y++) image.data.set(pixels.subarray((h-y-1)*w*4,(h-y)*w*4),y*w*4);
  ctx.putImageData(image,0,0);
  const alpha=(x,y)=>image.data[4*(y*w+x)+3];
  const half=f*visible.height/(2*d);
  for (const horizontal of [false,true]) {
    let i=0;
    while(i<Math.min(h-cy,w-cx) && (horizontal?alpha(cx+i,cy):alpha(cx,cy+i))<128) i++;
    const gap=(Math.atan(i/f)-Math.atan(half/f))*180/Math.PI;
    if (Math.abs(gap-5)>.1) throw Error('Rendered gap '+gap);
  }
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const out=canvas.getContext('2d');
  out.fillStyle='black';out.fillRect(0,0,w,h);
  const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(chart),c=>c.charCodeAt(0))],{type:'image/jpeg'}));
  out.drawImage(bitmap,0,0,1024,1024,cx-half,cy-half,2*half,2*half);
  out.drawImage(overlay,0,0);
  bitmap.close();draw.destroy();gl.deleteTexture(texture);gl.deleteFramebuffer(fbo);
  return canvas.toDataURL().split(',')[1];
}
