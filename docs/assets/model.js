/* Az-Screen 独立展台，几何与光照来自 Azi-Labs/Azi36 的 assets/models.js。 */
(() => {
  const face=document.querySelector('.prod-face');
  if(!face)return;
  const buffer = document.createElement('canvas');
  const gl = buffer.getContext('webgl2',{alpha:true,antialias:true,powerPreference:'low-power'});
  if(!gl)return;
  const size=buffer.width=buffer.height=768;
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
      uv=vec2(point.x,point.y-.022)/vec2(2.87,1.724)+.5;
      tint=paint;
      kind=material;
      // Az-Screen 的取景框合焦，图钉沿针轴落下。
      if(group==50.) p.xy*=1.+.014*sin(1.5*t)-.075*hit;
      if(group==51.) p+=vec3(.71,.48,.52)*(.052+.047*sin(1.5*t)-.09*hit);
      if(group==52.) p.y-=.05*hit;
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
      if(kind==3.) base=tint*1.2+vec3(.13)*key;
      if(kind==4.) base=tint*(.86+.32*key)+.06*softbox;
      if(kind==5.) base=tint*(.46+.54*key)+vec3(.06,.12,.19)*edge;
      if(kind==8.) {
        vec3 enamel=mix(vec3(.15,.24,.80),vec3(.26,.65,1.),clamp(.22+uv.y*.71-uv.x*.32,0.,1.));
        float gleam=1.-smoothstep(.0,.8,abs(uv.x-.18+.38*(1.-uv.y)));
        base=enamel*(.65+.48*key)+.15*gleam*vec3(.32,.70,1.)+.15*bar*top+.28*edge;
        base*=1.-.28*exp(-6.*length(uv-vec2(.715,.218)));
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

  // 带圆角和倒角的实体，最后两个参数用于安装斜向按键与侧面零件。
  function box(x,y,z,w,h,d,r,paint,material=0,angle=0,axis='z') {
    const b=Math.min(r*.78,d*.38,.058);
    const steps = r>=Math.min(w,h)*.49 ? 14 : 5;
    const ring = (steps+1)*4;
    const start=vertices.length/11;
    const ca=cos(angle),sa=sin(angle);
    const red=(paint>>16)/255, green=(paint>>8&255)/255, blue=(paint&255)/255;
    const orient=(u,v,a)=>{
      const f=u*ca-v*sa,g=u*sa+v*ca;
      return axis==='x' ? [a,g,-f] : axis==='y' ? [f,a,-g] : [f,g,a];
    };
    for(let l=0;l<6;l++) {
      const slope=[-PI/2,-PI/4,0,0,PI/4,PI/2][l];
      const radius=r-b*(1-cos(slope));
      const zz=(l>=3 ? 1 : -1)*(d*.5-b)+b*sin(slope);
      for(let i=0;i<ring;i++) {
        const corner=Math.floor(i/(steps+1));
        const a=(corner+i%(steps+1)/steps)*PI*.5;
        const u=(corner===1||corner===2 ? -1:1)*(w*.5-r)+radius*cos(a);
        const v=(corner>=2 ? -1:1)*(h*.5-r)+radius*sin(a);
        const [xx,yy,depth]=orient(u,v,zz);
        const normal=orient(cos(a)*cos(slope),sin(a)*cos(slope),sin(slope));
        vertices.push(x+xx,y+yy,z+depth,...normal,red,green,blue,material,group);
        if(!l) continue;
        const j=start+l*ring+i, k=i===ring-1 ? j-ring+1 : j+1;
        indices.push(j-ring,k-ring,k,j-ring,k,j);
      }
    }
    const end=start+5*ring;
    for(let i=1;i<ring-1;i++) indices.push(start,start+i+1,start+i,end,end+i,end+i+1);
  }
  function disc(x,y,z,r,d,c,m=1,axis='z') {
    box(x,y,z,r*2,r*2,d,r,c,m,0,axis);
  }
  function orb(x,y,z,rx,ry,rz,c,m=0,skirt=false) {
    const start=vertices.length/11, row=49;
    for(let j=0;j<=24;j++){
      const a=PI*j/24, s=sin(a);
      for(let i=0;i<row;i++){
        const b=2*PI*i/(row-1);
        const hem=skirt && j>11;
        const radius=hem ? (j>20 ? Math.cos((j-20)*PI/8) : 1) : s;
        const u=cos(b)*radius,v=cos(a),w=sin(b)*radius;
        const wave=hem ? .115*Math.cos(b*7)*Math.pow(-v,3)*radius : 0;
        vertices.push(x+rx*u,y+ry*v+wave,z+rz*w,u,hem ? (j>20 ? v : 0) : v,w,(c>>16)/255,(c>>8&255)/255,(c&255)/255,m,group);
        if(!i || !j) continue;
        const k=start+j*row+i;
        indices.push(k-row-1,k-row,k,k-row-1,k,k-1);
      }
    }
  }
  function screen() {
      // 两层铝壳、磨砂背板、蓝色釉面和独立悬起的白色取景标记。
      group=0;
      box(-.07,0,-.11,2.48,2.36,.64,.42,0x2542a9,1);
      box(-.07,0,-.384,2.42,2.31,.13,.39,0x366ff0);
      box(-.07,0,-.449,2.14,2.04,.034,.32,0x2237a0);
      for(let j=0;j<5;j++) box(-.07,.22-j*.11,-.48,.66,.048,.03,.024,0x122769);
      box(-.07,0,.141,2.49,2.37,.095,.42,0x162b80);
      box(-.07,0,.221,2.51,2.39,.144,.43,0x78b9ff,1);
      box(-.07,0,.291,2.405,2.286,.114,.389,0x3b71fc,8);
      for(let j=0;j<4;j++) box(1.174,-.52+j*.13,-.12,.324,.063,.023,.028,0x112472,0,0,'x');
      box(-.66,1.183,-.11,.67,.36,.08,.084,0x15216a,0,0,'y');
      group=52;
      box(-.66,1.235,-.11,.515,.28,.113,.075,0x62edff,1,0,'y');
      group=50;
      for(const x of [-1,1]) for(const y of [-1,1]){
        const a=-.07+x*.91,b=y*.855;
        box(a-x*.182,b,.369,.466,.123,.05,.055,0x1744b2);
        box(a,b-y*.18,.373,.123,.46,.053,.055,0x1744b2);
        box(a-x*.182,b,.421,.482,.127,.11,.061,0xf4fbff,4);
        box(a,b-y*.18,.423,.127,.48,.112,.061,0xf4fbff,4);
      }
      group=0;
      // 符号按桌面应用的 A 字折线制作，右下角的圆点由橘红色图钉代替。
      for(const [z,dy,c,m] of [[.378,-.039,0x1b41b2,0],[.443,0,0xf8fcff,4]]){
        box(-.32,.004+dy,z,.196,1.27,.13,.098,c,m,-.439);
        box(.137,.16+dy,z+.002,.196,.924,.13,.098,c,m,.48);
        box(.14,-.163+dy,z+.004,.49,.192,.13,.096,c,m);
      }
      group=51;
      // 在局部坐标里旋出金属针、收腰的钉身与高光帽，再将整组倾斜安装。
      const begin=vertices.length;
      disc(0,0,.26,.045,.658,0xdce5ff,2);
      disc(0,0,.596,.294,.12,0xd12f14);
      disc(0,0,.65,.28,.089,0xff582e,1);
      disc(0,0,.81,.15,.345,0xf6361d,1);
      disc(0,0,.98,.194,.096,0xe5351c);
      disc(0,0,1.062,.252,.157,0xff5839,1);
      orb(0,0,1.127,.217,.217,.045,0xff7654,1);
      const a=.663,b=1.194;
      for(let i=begin;i<vertices.length;i+=11){
        for(const j of [i,i+3]){
          const u=vertices[j],v=vertices[j+1],w=vertices[j+2];
          const x=u*cos(b)+w*sin(b);
          vertices[j]=x*cos(a)-v*sin(a)+(i===j?.394:0);
          vertices[j+1]=x*sin(a)+v*cos(a)-(i===j?.535:0);
          vertices[j+2]=w*cos(b)-u*sin(b)+(i===j?.344:0);
        }
      }
      group=0;
      return [.38,.25,.14,1.84];
    }
  const camera=screen();
  face.append(buffer);
  const item={face,hot:0,count:indices.length};
  bindOrbit(item);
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
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let frame=0, last=0;

  function bindOrbit(item) {
    const { face } = item;
    const orbit = item.orbit = { angle:0, pitch:0, drag:null, turn:0, lift:0 };
    face.classList.add('interactive');
    face.tabIndex = 0;
    face.setAttribute('role','group');
    face.setAttribute('aria-label','Az-Screen 三维模型，可拖动或用方向键旋转，回车复位');
    face.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      face.setPointerCapture(e.pointerId);
      orbit.drag = { x:e.clientX, y:e.clientY, turn:orbit.angle, lift:orbit.pitch };
      face.classList.add('grabbing');
    });
    const limit = p => Math.min(.88, Math.max(-1.08, p));
    face.addEventListener('pointermove', e => {
      if (!orbit.drag || !face.hasPointerCapture(e.pointerId)) return;
      const ratio = 4.5 / face.offsetWidth;
      orbit.angle = orbit.drag.turn - (e.clientX - orbit.drag.x) * ratio;
      orbit.pitch = limit(orbit.drag.lift + (e.clientY - orbit.drag.y) * ratio * .55);
      request();
    });
    face.addEventListener('lostpointercapture', () => {
      orbit.drag = null;
      face.classList.remove('grabbing');
    });
    face.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft') orbit.angle += PI/8;
      else if (e.key === 'ArrowRight') orbit.angle -= PI/8;
      else if (e.key === 'ArrowUp') orbit.pitch = limit(orbit.pitch - .2);
      else if (e.key === 'ArrowDown') orbit.pitch = limit(orbit.pitch + .2);
      else if (e.key === 'Enter' || e.key === 'Home') orbit.pitch = orbit.angle = 0;
      else return;
      e.preventDefault();
      request();
    });
  }
  function request() {
    if(!frame && item.active && !document.hidden && !gl.isContextLost()) frame=requestAnimationFrame(draw);
  }
  function draw(now){
    frame=0;
    if(!item.active||document.hidden)return;
    const dt=Math.min(.1,(now-last)*.001);
    if(!reduced.matches && dt<.032){request();return;}
    last=now;
    const [azimuth,pitch,roll,scale]=camera;
    item.start ??= now;
    const t=reduced.matches ? 0 : (now-item.start)*.001;
    const target=Number(!reduced.matches && face.matches(':hover,:focus-within'));
    const blend = 1-Math.exp(-dt*10);
    item.hot += (target-item.hot)*blend;
    const orbit=item.orbit;
    if (orbit) {
      const weight = reduced.matches || orbit.drag ? 1 : blend;
      orbit.turn += (orbit.angle-orbit.turn)*weight;
      orbit.lift += (orbit.pitch-orbit.lift)*weight;
    }
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.uniform4f(view,azimuth+(orbit?.turn || 0)+.13*sin(t*.75),
      pitch+(orbit?.lift || 0)+.045*sin(t),
      roll+.032*sin(t*.72),scale+.06*item.hot);
    gl.uniform2f(motion,t,item.hot);
    gl.drawElements(gl.TRIANGLES,item.count,gl.UNSIGNED_INT,0);
    face.querySelector('img').hidden=true;
    if(!reduced.matches)request();
  }
  const visible=new IntersectionObserver(([e])=>{item.active=e.isIntersecting;request()});
  visible.observe(face);
  document.addEventListener('visibilitychange',request);
  reduced.addEventListener('change',request);
  buffer.addEventListener('webglcontextlost',()=>{
    visible.disconnect();
    face.classList.remove('interactive','grabbing');
    for(const attr of ['role','tabindex','aria-label'])face.removeAttribute(attr);
    face.querySelector('img').hidden=false;
    buffer.remove();
  });
})();
