/* Az-Screen 独立展台，几何与光照来自 Azi-Labs/Azi36 的 assets/models.js。 */
(() => {
  // 首次编译着色器可能耗时数百毫秒。由 Worker 接手画布，主线程只发送姿态。
  if (typeof document === 'undefined') {
    self.onmessage = ({data:canvas}) => {
      const render = createRenderer(canvas);
      if (!render) { self.postMessage('unavailable'); return; }
      canvas.addEventListener('webglcontextlost', () => self.postMessage('unavailable'));
      self.onmessage = ({data:pose}) => {
        render(pose);
        self.postMessage('painted');
      };
      self.postMessage('ready');
    };
    return;
  }

  const face = document.querySelector('.prod-face');
  if (!face) return;
  const icon = face.querySelector('img');
  const buffer = document.createElement('canvas');
  const coarse = matchMedia('(pointer:coarse)').matches;
  buffer.width = buffer.height = coarse ? Math.min(512, Math.ceil(face.offsetWidth * devicePixelRatio)) : 512;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const controls = new AbortController();
  const {signal} = controls;
  const {PI} = Math;
  const orbit = { angle:0, pitch:0, drag:null, turn:0, lift:0 };
  let active=false, frame=0, last=0, start, hot=0;
  let worker, render, busy=false, dirty=false;
  const visible = new IntersectionObserver(([entry]) => {
    active = entry.isIntersecting;
    request();
  });

  function fallback() {
    visible.disconnect();
    controls.abort();
    cancelAnimationFrame(frame);
    worker?.terminate();
    face.classList.remove('interactive','grabbing');
    for (const attr of ['role','tabindex','aria-label']) face.removeAttribute(attr);
    icon.hidden = false;
    buffer.remove();
  }

  function ready() {
    face.append(buffer);
    visible.observe(face);
    document.addEventListener('visibilitychange',request,{signal});
    reduced.addEventListener('change',request,{signal});
    face.classList.add('interactive');
    face.tabIndex = 0;
    face.setAttribute('role','group');
    face.setAttribute('aria-label','Az-Screen 三维模型，可拖动或用方向键旋转，回车复位');
    face.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      face.setPointerCapture(e.pointerId);
      orbit.drag = { x:e.clientX, y:e.clientY, turn:orbit.angle, lift:orbit.pitch };
      face.classList.add('grabbing');
    }, {signal});
    const limit = p => Math.min(.88, Math.max(-1.08, p));
    face.addEventListener('pointermove', e => {
      if (!orbit.drag || !face.hasPointerCapture(e.pointerId)) return;
      const ratio = 4.5 / face.offsetWidth;
      orbit.angle = orbit.drag.turn - (e.clientX - orbit.drag.x) * ratio;
      orbit.pitch = limit(orbit.drag.lift + (e.clientY - orbit.drag.y) * ratio * .55);
      request();
    }, {signal});
    face.addEventListener('lostpointercapture', () => {
      orbit.drag = null;
      face.classList.remove('grabbing');
    }, {signal});
    face.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft') orbit.angle += PI/8;
      else if (e.key === 'ArrowRight') orbit.angle -= PI/8;
      else if (e.key === 'ArrowUp') orbit.pitch = limit(orbit.pitch - .2);
      else if (e.key === 'ArrowDown') orbit.pitch = limit(orbit.pitch + .2);
      else if (e.key === 'Enter' || e.key === 'Home') orbit.pitch = orbit.angle = 0;
      else return;
      e.preventDefault();
      request();
    }, {signal});
  }

  function request() {
    if (busy) { dirty=true; return; }
    if (!frame && active && !document.hidden) frame=requestAnimationFrame(draw);
  }

  function draw(now) {
    frame=0;
    if (!active || document.hidden) return;
    const dt=Math.min(.1,(now-last)*.001);
    if (!reduced.matches && dt<.032) { request(); return; }
    last=now;
    start ??= now;
    const t=reduced.matches ? 0 : (now-start)*.001;
    const target=Number(!reduced.matches && face.matches(':hover,:focus-within'));
    const blend=1-Math.exp(-dt*10);
    hot+=(target-hot)*blend;
    const weight=reduced.matches || orbit.drag ? 1 : blend;
    orbit.turn+=(orbit.angle-orbit.turn)*weight;
    orbit.lift+=(orbit.pitch-orbit.lift)*weight;
    const pose={t,hot,turn:orbit.turn,lift:orbit.lift};
    if (worker) {
      busy=true;
      worker.postMessage(pose);
    } else {
      render(pose);
      painted();
    }
  }

  function painted() {
    if (!icon.hidden) icon.hidden=true;
    busy=false;
    if (dirty || !reduced.matches) request();
    dirty=false;
  }

  if (window.Worker && buffer.transferControlToOffscreen) {
    try {
      worker = new Worker(document.currentScript.src);
      worker.onerror = fallback;
      worker.onmessage = ({data}) => {
        if (data === 'ready') ready();
        else if (data === 'painted') painted();
        else fallback();
      };
      const canvas = buffer.transferControlToOffscreen();
      worker.postMessage(canvas,[canvas]);
    } catch { fallback(); }
  } else if (!coarse) {
    // 旧桌面浏览器仍可直接渲染；旧触屏浏览器保留应用图标。
    render=createRenderer(buffer);
    if (render) {
      buffer.addEventListener('webglcontextlost', fallback, {once:true});
      ready();
    }
  }
})();

function createRenderer(buffer) {
  const gl = buffer.getContext('webgl2',{alpha:true,antialias:true,powerPreference:'low-power'});
  if(!gl)return;
  const size=buffer.width;
  const program = gl.createProgram();
  function attach(type,source) {
    const shader=gl.createShader(type);
    gl.shaderSource(shader,source);
    gl.compileShader(shader);
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  }
  attach(gl.VERTEX_SHADER,`#version 300 es
    layout(location=0) in vec3 point;
    layout(location=1) in vec3 normal;
    layout(location=2) in vec3 paint;
    layout(location=3) in float material;
    layout(location=4) in float group;
    uniform vec4 view;
    uniform vec2 motion;
    out vec3 n, tint, pos;
    out vec2 uv;
    flat out float kind;
    mat2 turn(float a) {
      return mat2(cos(a),sin(a),-sin(a),cos(a));
    }
    void main(){
      float t=motion.x, hit=motion.y;
      vec3 p=point;
      n=normal;
      uv=point.xy*.5+.5;
      tint=paint;
      kind=material;
      // Az-Screen 的取景框合焦，图钉沿针轴落下。
      if(group==50.) p.xy*=1.+.014*sin(1.5*t)-.075*hit;
      if(group==51.) p+=vec3(.65,.65,.40)*(.052+.047*sin(1.5*t)-.09*hit);

      mat2 yaw=turn(view.x),pitch=turn(view.y),roll=turn(view.z);
      p.xz=yaw*p.xz; n.xz=yaw*n.xz;
      p.yz=pitch*p.yz; n.yz=pitch*n.yz;
      p.xy=roll*p.xy; n.xy=roll*n.xy;
      pos=p;
      p.y+=.044*sin(t*1.35);
      gl_Position=vec4(p.xy/view.w,-p.z*.16,1.-p.z/13.);
    }`);
  attach(gl.FRAGMENT_SHADER,`#version 300 es
    precision highp float;
    in vec3 n,tint,pos;
    in vec2 uv;
    flat in float kind;
    out vec4 color;
    void main(){
      vec3 N=normalize(n), V=normalize(vec3(0,0,13)-pos);
      vec3 R=reflect(-V,N);
      float key=max(0.,dot(N,normalize(vec3(-.56,.81,.64))));
      float side=max(0.,dot(N,normalize(vec3(1.,.42,-.22))));
      float edge=pow(1.-max(0.,dot(N,V)),3.);
      float softbox=smoothstep(.73,1.,dot(R,normalize(vec3(-.56,.87,.35))));
      float bar=1.-smoothstep(.12,.2,abs(R.x*.84+.34*R.y+.56));
      float top=smoothstep(.25,.98,R.y);
      float gloss=kind==1. ? .54 : kind==2. ? .92 : .29;
      vec3 base=tint*(.52+.55*key+.16*side+.11*N.y)*(.95+.06*pos.y);
      base+=vec3(.27,.50,.72)*(.16*side+.07*edge);
      base+=gloss*(.50*softbox+.34*bar*(.25+top)+.52*top+.48*edge);
      base+=vec3(.29,.58,.92)*smoothstep(.75,.97,-R.z)*.34;
      if(kind==2.) base+=vec3(.08,.18,.33)*max(0.,-R.y);
      if(kind==4.) {
        base=tint*(.86+.32*key)+.06*softbox;
        float shadow=exp(-6.*length(uv-vec2(.58,.48)));
        base-=vec3(.26,.22,.04)*(shadow+.08*(1.-uv.y));
      }
      if(kind==8.) {
        float f=clamp(.28+.82*uv.y-.45*uv.x,0.,1.);
        vec3 enamel=mix(vec3(.55,.12,1.),vec3(.23,.32,1.),smoothstep(0.,.36,f));
        enamel=mix(enamel,vec3(.12,.87,1.),smoothstep(.38,1.,f));
        base=enamel*(.60+.57*key)+.14*bar*top+.38*edge+.18*top;
      }
      color=vec4(base,1);
    }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) return;
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  gl.viewport(0,0,size,size);
  const view=gl.getUniformLocation(program,'view'), motion=gl.getUniformLocation(program,'motion');
  const {cos,sin,PI}=Math;
  const vertices=[], indices=[];
  let group=0;

  // 带圆角和倒角的实体，底板与图钉共用。
  function box(x,y,z,w,h,d,r,paint,material=0) {
    const b=Math.min(r*.78,d*.38,.058);
    const steps = r>=Math.min(w,h)*.49 ? 14 : 5;
    const ring = (steps+1)*4;
    const start=vertices.length/11;
    const red=(paint>>16)/255, green=(paint>>8&255)/255, blue=(paint&255)/255;
    for(let l=0;l<6;l++) {
      const slope=[-PI/2,-PI/4,0,0,PI/4,PI/2][l];
      const radius=r-b*(1-cos(slope));
      const zz=(l>=3 ? 1 : -1)*(d*.5-b)+b*sin(slope);
      for(let i=0;i<ring;i++) {
        const corner=Math.floor(i/(steps+1));
        const a=(corner+i%(steps+1)/steps)*PI*.5;
        const u=(corner===1||corner===2 ? -1:1)*(w*.5-r)+radius*cos(a);
        const v=(corner>=2 ? -1:1)*(h*.5-r)+radius*sin(a);
        vertices.push(x+u,y+v,z+zz,cos(a)*cos(slope),sin(a)*cos(slope),sin(slope),
          red,green,blue,material,group);
        if(!l) continue;
        const j=start+l*ring+i, k=i===ring-1 ? j-ring+1 : j+1;
        indices.push(j-ring,k-ring,k,j-ring,k,j);
      }
    }
    const end=start+5*ring;
    for(let i=1;i<ring-1;i++) indices.push(start,start+i+1,start+i,end,end+i,end+i+1);
  }
  function disc(x,y,z,r,d,c,m=1) {
    box(x,y,z,r*2,r*2,d,r,c,m);
  }
  function orb(x,y,z,rx,ry,rz,c,m=0) {
    const start=vertices.length/11, row=49;
    for(let j=0;j<=24;j++){
      const a=PI*j/24, s=sin(a);
      for(let i=0;i<row;i++){
        const b=2*PI*i/(row-1);
        const u=cos(b)*s,v=cos(a),w=sin(b)*s;
        vertices.push(x+rx*u,y+ry*v,z+rz*w,u,v,w,(c>>16)/255,(c>>8&255)/255,(c&255)/255,m,group);
        if(!i || !j) continue;
        const k=start+j*row+i;
        indices.push(k-row-1,k-row,k,k-row-1,k,k-1);
      }
    }
  }
  // 取景框的四角共用一条截面，在拐角内侧反转法线和倒角方向。
  function bracket(x,y) {
    const arcs = [
      [.30,.86,.08, 2,1], [.66,.66,.28, 1,0], [.86,.30,.08, 0,-1],
      [.71,.30,.08,-1,-2], [.49,.49,.14, 0,1], [.30,.71,.08,-1,-2],
    ];
    const start=vertices.length/11, steps=10, count=arcs.length*(steps+1);
    const slopes=[-PI/2,-PI/4,0,0,PI/4,PI/2];
    slopes.forEach((s,l)=>{
      const z=.18+(l<3?-.055:.055)+.04*sin(s);
      for(const [u,v,r,from,to] of arcs){
        const sign=from>to?1:-1;
        const radius=r-sign*.04*(1-cos(s));
        for(let i=0;i<=steps;i++){
          const a=(from+(to-from)*i/steps)*PI/2;
          vertices.push(x*(u+radius*cos(a)),y*(v+radius*sin(a)),z,
            x*sign*cos(a)*cos(s),y*sign*sin(a)*cos(s),sin(s),1,1,1,8,50);
        }
      }
      if(!l)return;
      const base=start+l*count;
      for(let i=0;i<count;i++){
        const j=base+i,k=base+(i+1)%count;
        indices.push(j-count,k-count,k,j-count,k,j);
      }
    });
    for(const base of [start,start+5*count]){
      const corner=base+4*(steps+1)+steps/2;
      for(let i=0;i<count;i++) indices.push(corner,base+i,base+(i+1)%count);
    }
  }
  function screen() {
    // 浅色底板、蓝紫取景框和图钉分别建模，保留拖动、键盘与悬停反馈。
    group=0;
    box(0,0,-.13,2.50,2.50,.41,.53,0xa6b8ea,1);
    box(0,0,.025,2.49,2.49,.15,.52,0xecf2ff,4);
    for(const x of [-1,1])for(const y of [-1,1])bracket(x,y);
    group=51;
    const begin=vertices.length;
    disc(0,0,.30,.043,.70,0x4057da,2);
    disc(0,0,.68,.39,.145,0xff4d27,1);
    disc(0,0,.73,.36,.112,0xff7831,1);
    disc(0,0,.94,.197,.42,0xff5522,1);
    disc(0,0,1.16,.32,.145,0xff4829,1);
    disc(0,0,1.23,.30,.13,0xff9726,1);
    orb(0,0,1.27,.26,.26,.06,0xffb83c,1);
    const a=PI/4,b=1.16;
    for(let i=begin;i<vertices.length;i+=11){
      for(const j of [i,i+3]){
        const u=vertices[j],v=vertices[j+1],w=vertices[j+2];
        const x=u*cos(b)+w*sin(b);
        vertices[j]=x*cos(a)-v*sin(a)-(i===j ? .48 : 0);
        vertices[j+1]=x*sin(a)+v*cos(a)-(i===j ? .48 : 0);
        vertices[j+2]=w*cos(b)-u*sin(b)+(i===j ? .247 : 0);
      }
    }
    return [.31,.25,.12,1.80];
  }
  const camera=screen();
  const count=indices.length;
  function upload(target,array) {
    gl.bindBuffer(target,gl.createBuffer());
    gl.bufferData(target,array,gl.STATIC_DRAW);
  }
  upload(gl.ARRAY_BUFFER,new Float32Array(vertices));
  upload(gl.ELEMENT_ARRAY_BUFFER,new Uint32Array(indices));
  let offset=0;
  [3,3,3,1,1].forEach((n,i)=>{
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i,n,gl.FLOAT,false,44,offset);
    offset+=n*4;
  });
  vertices.length=indices.length=0;
  const [azimuth,pitch,roll,scale]=camera;
  return ({t,hot,turn,lift}) => {
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.uniform4f(view,azimuth+turn+.13*sin(t*.75),
      pitch+lift+.045*sin(t),roll+.032*sin(t*.72),scale+.06*hot);
    gl.uniform2f(motion,t,hot);
    gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_INT,0);
  };
}
