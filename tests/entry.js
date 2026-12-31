// Small fake XR runtime for the page-level timing and gesture test.
export function installRuntime() {
  let gl, session, layers;
  const id=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const views=['left','right'].map(eye=>({eye,projectionMatrix:id,transform:{inverse:{matrix:id}}}));
  window.XRRigidTransform=class {
    constructor(p) {
      this.position=p; this.matrix=id.slice(); this.matrix.set([p.x,p.y,p.z],12);
    }
  };
  const frame={getViewerPose:()=>({views,transform:{matrix:id}})};
  const target=(width,height)=>{
    const colorTexture=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,colorTexture);
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,width,height);
    gl.bindTexture(gl.TEXTURE_2D,null);
    return {destroy:()=>gl.deleteTexture(colorTexture),sub:eye=>({
      colorTexture,viewport:{x:eye==='right'?width/2:0,y:0,width:width/2,height},
    })};
  };
  window.XRWebGLBinding=class {
    createProjectionLayer() { return target(512,256); }
    createQuadLayer(init) {
      window.entryDistance=init.transform.position.z;
      return Object.assign(target(init.viewPixelWidth*2,init.viewPixelHeight),init);
    }
    getViewSubImage(layer,view) {return layer.sub(view.eye);}
    getSubImage(layer,frame,eye) {return layer.sub(eye);}
  };
  WebGL2RenderingContext.prototype.makeXRCompatible=async function(){gl=this;};
  Object.defineProperty(navigator,'xr',{value:{
    isSessionSupported:async()=>true,
    requestSession:async()=>{
      session=Object.assign(new EventTarget(),{
        inputSources:[],renderState:{layers:[]},
        requestReferenceSpace:async()=>new EventTarget(),
        updateRenderState(state){layers=state.layers;},
        requestAnimationFrame(cb){return requestAnimationFrame(t=>{
          session.renderState.layers=layers;
          cb(t,frame);
        });},
        cancelAnimationFrame:id=>cancelAnimationFrame(id),
        async end(){this.dispatchEvent(new Event('end'));},
      });
      window.finishEntry=()=>session.end();
      return session;
    },
  }});
}
