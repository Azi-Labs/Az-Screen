/* 只操作本页绘制的插画，不读取屏幕或剪贴板。 */
(() => {
  const demo = document.querySelector('.az-demo');
  const toggle = document.getElementById('demo-toggle');
  const tools = [
    ['crop','框选','M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M7 8h10v8H7z'],
    ['arrow','箭头','M4 20 20 4M8 4h12v12'],
    ['number','序号','M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M10 10l2-2v8m-2 0h4'],
    ['mask','实色遮挡','M3 5h18v14H3zM3 12l7-7M4 19 18 5m-6 14 9-9'],
    ['undo','撤销','M3 11h11a6 6 0 0 1 6 6M9 5l-6 6 6 6'],
    ['reset','重新开始','M4 10a8 8 0 1 1 1 7M4 4v6h6'],
    ['pin','贴图','M14 3l7 7m-2-2-5 6-.5 4.5-8-8L10 10l6-5M9 15l-6 6'],
  ];
  const pinTools = [
    ['smaller','缩小','M4 12h16'],
    ['larger','放大','M4 12h16M12 4v16'],
    ['rotate','顺时针旋转','M20 10a8 8 0 1 0-1 7M20 4v6h-6'],
    ['edit','编辑','m4 16-1 5 5-1L21 7l-4-4L4 16Zm10-10 4 4'],
  ];
  const icon = path => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>`;
  const controls = list => list.map(([id,name,path]) => {
    const action = id==='pin'||id==='edit';
    return `<button type="button" data-tool="${id}" class="${action?'stick':''}" aria-label="${name}" title="${name}">${icon(path)}${action?'<span>'+name+'</span>':''}</button>`;
  }).join('');
  demo.innerHTML = `<div class="shot-frame">
      <canvas width="960" height="570" aria-label="拖动框选或标注插画，方向键移动选区，按 T 贴图" tabindex="0"></canvas>
      <output aria-label="选区尺寸" aria-live="off"></output>
      <div class="float-shot" hidden><canvas tabindex="0" aria-label="贴图，可拖动或用方向键移动，按 E 返回编辑"></canvas><button aria-label="收起贴图" type="button">${icon('M5 5l14 14M19 5 5 19')}</button></div>
    </div>
    <div class="shot-tools" role="group" aria-label="标注工具">${controls(tools)}</div>
    <div class="shot-tools" role="group" aria-label="贴图工具" hidden>${controls(pinTools)}</div>
    <p class="hint" role="status"></p>`;
  const [toolbar,pinbar] = demo.querySelectorAll('.shot-tools');
  const board = demo.querySelector('canvas'), ctx = board.getContext('2d');
  const pin = demo.querySelector('.float-shot'), copy = pin.querySelector('canvas');
  const hint = demo.querySelector('.hint'), size = demo.querySelector('output');
  const paper = document.createElement('canvas'), base = document.createElement('canvas');
  const W = paper.width = base.width = board.width, H = paper.height = base.height = board.height;
  const g = base.getContext('2d'), pen = paper.getContext('2d');
  const clamp = (x,min,max) => Math.max(min,Math.min(x,max));

  // 同一幅插画供标注和贴图共用。色带、水面和树影只在载入时绘制一次。
  function landscape() {
    const fill=(color,path)=>{g.fillStyle=color;g.fill(new Path2D(path));};
    const band=(y,h,...colors)=>{
      const gradient=g.createLinearGradient(0,y,0,y+h);
      colors.forEach((c,i)=>gradient.addColorStop(i/(colors.length-1),c));
      return gradient;
    };
    const sky=band(0,370,'#4673e8','#899eff','#dcb3ee','#ffd0a1','#ff8558');
    g.fillStyle=sky; g.fillRect(0,0,W,H);
    const glow=g.createRadialGradient(646,192,42,646,192,300);
    glow.addColorStop(0,'#ffb873ed'); glow.addColorStop(.6,'#ffb36755');
    glow.addColorStop(1,'#ffdc8600');
    g.fillStyle=glow; g.fillRect(300,0,660,400);
    fill('#ffdfd87d','M-20 179Q51 146 151 168L233 176 203 178 325 185H-20M529 151Q605 127 667 141L859 151ZM722 110Q863 83 971 100V107Z');
    g.beginPath(); g.arc(646,192,57,0,Math.PI*2); g.fillStyle='#fff7cf'; g.fill();
    fill('#fff1ce92','M513 213Q638 201 759 213L923 220H511L619 216ZM79 228L304 214 435 218Z');
    fill('#de8e9a','M0 285 113 220 147 243 184 233 317 319 482 237 540 264 575 251 629 292 757 203 772 209 855 151 960 192V405H0Z');
    fill('#ffe1ba','M666 267 757 203 772 209 855 151 823 184 800 200 785 219 762 211 747 224 738 222Z');
    fill(band(204,169,'#957ed9','#f59697'),'M0 258 64 192 158 249 214 213 358 297 440 235 477 251 513 227 637 310 721 274 825 192 960 302V400H0Z');
    fill('#f9bcc5','M487 247 513 227 561 259 519 242 517 250 509 241Z');
    fill(band(125,236,'#7a84ec','#ad80cc'),'M-20 283 89 258 134 213 180 237 219 198 259 217 298 166 351 125 435 216 465 226 519 287 586 324 515 399H0Z');
    fill('#5956b1','M352 125 370 193 356 221 391 251 404 294 482 321 539 365 670 384 519 287 465 226 435 216Z');
    fill('#fff3e3','M216 237 298 166 351 125 435 216 379 179 388 202 343 168 291 216 301 189Z');
    fill('#ffb88f','M351 125 435 216 465 226 496 263 460 234 438 236 410 211 379 179 388 202 364 184Z');
    fill('#f9cee4','M197 220 219 198 259 217 228 213 224 218 215 211Z');
    fill('#6555aa','M0 270 96 295 172 251 224 270 367 344 290 368 0 382ZM551 336 653 302 706 306 804 258 923 206 969 236V394H535Z');
    fill(band(260,130,'#363e99','#4f4491'),'M0 202Q143 318 256 322T522 381Q693 342 751 321T960 250V407H0Z');
    fill('#2c3180','M0 289Q236 318 390 393Q579 371 720 345T960 289V407H0Z');
    const water=band(390,180,'#ffd5ad','#ab8ee9','#6c78da','#364dbc');
    g.fillStyle=water;g.fillRect(0,390,W,H-390);
    fill('#5358ac96','M0 390H405L562 403 298 419 270 442H0ZM960 390H457L700 402 829 429H960Z');
    for(let i=0;i<90;i++){
      g.fillStyle=i%3?'#ffc49699':'#fffac3cb';
      g.fillRect(627+Math.cos(i*3.5)*(27+i*.62),391+i*2,13+Math.sin(i*.59)*18+20,1+i%3);
      g.fillStyle='#eabbe798';
      g.fillRect(204+(i*211%630),396+(i*13%147),28+i%30,1.5);
    }
    fill('#232b78','M0 388Q196 396 352 430T644 570H0ZM960 366Q827 367 758 416L960 432Z');
    function pine(x,y,h,color){
      g.save();g.translate(x,y);g.scale(h/100,h/100);
      fill(color,'M-2 0V-13L-21-7L-15-14L-25-11L-12-27L-22-23L-11-38L-17-35L-9-47L-17-44L-7-61L-13-56L-5-73L-8-70L0-100L7-74L4-76L11-63L5-66L15-50L8-52L19-36L11-41L21-27L13-30L20-18L15-21L26-10L14-13L19-8L2-13V0Z');
      g.restore();
    }
    for(let i=0;i<90;i++){
      const x=i*11;
      if(x>362&&x<780)continue;
      const y=x>780?418-.18*(x-780):408+x*.109;
      const h=31+70*(1+Math.cos(i*5.7))*.5+Math.max(0,125-x)*.93;
      pine(x,y,h,'#20276d');
    }
    fill('#141b56','M0 405Q149 397 262 469T584 570H0ZM960 451Q798 460 671 570H960Z');
    for(const [x,y,h] of [[27,525,254],[74,468,234],[106,431,95],[156,479,173],[186,485,115],[335,539,90],[393,570,143],[863,514,95],[906,494,197],[958,490,257]])pine(x,y,h,'#141b56');
    // 松林旁亮着灯的小屋。
    fill('#171749','M205 432V395L227 370H279L304 393V432Z');
    fill('#a05176','M211 395 228 376 245 395V425H211Z');
    fill('#f39784','M197 400 226 367H280L301 390H247L226 373 201 402Z');
    fill('#ffcb73','M222 398H231V415H222ZM257 398H264V407H257ZM274 398H281V407H274Z');
    for (const [x,y,z] of [[459,136,.95],[492,121,.6],[513,149,.72]]) {
      g.save();g.translate(x,y);g.scale(z,z);
      fill('#4c4789','M-15-5Q-6-7 0 0Q8-10 18-9Q4-5 0 5Q-6-3-15-5');g.restore();
    }
  }
  landscape();
  const messages = {
    crop:'拖出一个新选区，或用方向键微调位置。',
    arrow:'在选区里拖出箭头，点「贴图」试试。',
    number:'在选区内点一下，依次标上序号。',
    mask:'拖动覆盖一块区域，点撤销可恢复。',
  };
  let box, marks, history, active, gesture;
  const buttons = [...demo.querySelectorAll('[data-tool]')];
  function select(name) {
    active=name;
    for (const b of buttons) if (messages[b.dataset.tool]) b.setAttribute('aria-pressed', b.dataset.tool===name);
    hint.textContent = messages[name];
  }
  const initialBox={x:118,y:86,w:726,h:380};
  const initialMarks=[{kind:'arrow',x:497,y:280,X:591,Y:233},{kind:'number',x:239,y:156,n:1}];
  function reset() {
    box=initialBox; marks=initialMarks;
    history=[];gesture=null;pin.hidden=true;
    select('arrow');paint();
  }
  function mark({kind,x,y,X,Y,n,scale=1}) {
    pen.save();
    pen.fillStyle='#ff4949'; pen.lineJoin='round';
    if (kind==='arrow') {
      const d=Math.hypot(X-x,Y-y),h=Math.min(29,d*.5);
      pen.translate(x,y);pen.rotate(Math.atan2(Y-y,X-x));
      pen.beginPath();pen.moveTo(0,-2);
      for(const [a,b] of [[d-h*.82,-6],[d-h,-14],[d,0],[d-h,14],[d-h*.82,6],[0,2]]) pen.lineTo(a,b);
      pen.closePath();pen.fill();
    } else if (kind==='number') {
      pen.translate(x,y);pen.scale(scale,scale);pen.translate(-x,-y);
      pen.beginPath();pen.arc(x,y,21,0,2*Math.PI);pen.fill();
      pen.lineWidth=3;pen.strokeStyle='white';pen.stroke();
      pen.fillStyle='white'; pen.font='bold 25px sans-serif';pen.textBaseline='middle';pen.textAlign='center';pen.fillText(n,x,y+1);
    } else { pen.fillStyle='#142141';pen.fillRect(x,y,X-x,Y-y); }
    pen.restore();
  }

  function paint({x,y,w,h}=box, annotations=marks) {
    pen.drawImage(base,0,0);pen.save();pen.beginPath();pen.rect(x,y,w,h);pen.clip();
    annotations.forEach(mark);
    if(gesture&&gesture.kind!=='crop')mark(gesture);
    pen.restore();
    ctx.drawImage(paper,0,0);
    ctx.beginPath();ctx.rect(0,0,W,H);ctx.rect(x,y,w,h);ctx.fillStyle='#10194373';ctx.fill('evenodd');
    if(!w||!h){size.hidden=true;return;}
    if(size.hidden)size.hidden=false;
    ctx.save();ctx.shadowColor='#2945ff';ctx.shadowBlur=10;
    ctx.lineWidth=3;ctx.strokeStyle='#f8fcff';ctx.strokeRect(x,y,w,h);ctx.restore();
    ctx.fillStyle='white';ctx.strokeStyle='#3660ef';ctx.lineWidth=2;
    for(const a of [x,x+w/2,x+w])for(const b of [y,y+h/2,y+h]){
      if(a===x+w/2&&b===y+h/2)continue;
      if(w>55&&h>33){ctx.fillRect(a-6,b-6,12,12);ctx.strokeRect(a-6,b-6,12,12);}
    }
    const dimensions=w+' × '+h;
    if(size.value!==dimensions)size.value=dimensions;
    size.style.left='min('+Math.max(1.5,x/W*100)+'%, calc(100% - 93px))';
    size.style.top='max(clamp(24px, 15%, 40px), '+y/H*100+'%)';
    buttons.find(b=>b.dataset.tool==='undo').disabled=!history.length;
  }
  function remember() {
    history.push({box,marks});
    if(history.length>50)history.shift();
  }
  function place(x,y) {
    const r=board.getBoundingClientRect();
    if(!r.width)return;
    pin.style.left=clamp(x,0,Math.max(0,r.width-pin.offsetWidth))/r.width*100+'%';
    pin.style.top=clamp(y,0,Math.max(0,r.height-pin.offsetHeight))/r.height*100+'%';
  }
  let turn, zoom, pinMotion, start;
  const smaller = pinbar.querySelector('[data-tool="smaller"]');
  const larger = pinbar.querySelector('[data-tool="larger"]');
  function renderPin() {
    const {x,y,w,h}=box;
    const wasPinned=!pin.hidden && !pin.inert;
    const centerX=pin.offsetLeft + pin.offsetWidth/2;
    const centerY=pin.offsetTop + pin.offsetHeight/2;
    copy.width=turn%2?h:w;
    copy.height=turn%2?w:h;
    const preview=copy.getContext('2d');
    preview.translate(copy.width/2,copy.height/2);
    preview.rotate(turn*Math.PI/2);
    preview.drawImage(paper,x,y,w,h,-w/2,-h/2,w,h);
    pin.hidden=false;
    const r=board.getBoundingClientRect();
    const scale=Math.min((r.width-12)/copy.width,(r.height-12)/copy.height)*zoom/10;
    pin.style.width=100*(copy.width*scale+6)/r.width+'%';
    pin.style.height=100*(copy.height*scale+6)/r.height+'%';
    place((wasPinned?centerX:r.width*.55)-pin.offsetWidth/2,(wasPinned?centerY:r.height*.51)-pin.offsetHeight/2);
    smaller.disabled=zoom===3;
    larger.disabled=zoom===10;
  }
  window.addEventListener('resize',()=>{ if(!pinbar.hidden)renderPin(); });
  // 工具栏立即切换，贴图在收起的最后一帧才隐藏。反向操作从当前帧接续。
  function animatePin(open) {
    const rest={opacity:1,transform:'none'};
    const {opacity,transform}=getComputedStyle(pin);
    const from=pinMotion?{opacity,transform}:open?{opacity:.55,transform:'scale(1.17)'}:rest;
    pinMotion?.cancel();
    pinMotion=null;
    pin.inert=!open;
    if(reduced.matches||!pin.animate){pin.hidden=!open;return;}
    const motion=pin.animate(open
      ? [from,{offset:.68,opacity:1,transform:'scale(.98)'},rest]
      : [from,{opacity:0,transform:'translateY(8px) scale(.92)'}],
      {duration:open?360:230,fill:'forwards',easing:open?'ease-out':'cubic-bezier(.4,0,.7,.5)'});
    pinMotion=motion;
    motion.onfinish=()=>{
      if(pinMotion!==motion)return;
      pinMotion=null;
      pin.hidden=!open;
      motion.cancel();
    };
  }
  function togglePin() {
    const open=pinbar.hidden;
    board.tabIndex=open?-1:0;
    toolbar.hidden=open;
    pinbar.hidden=!open;
    size.hidden=open;
    replay.hidden=open||reduced.matches;
    toggle.querySelector('span').textContent=open?'返回标注':'试试贴图';
    toggle.querySelector('use').setAttribute('href',open?'#pencil':'#pin');
    if (open) {
      turn=0; zoom=6;
      ctx.drawImage(base,0,0);
      ctx.fillStyle='#08113274';
      ctx.fillRect(0,0,W,H);
      renderPin();
      animatePin(true);
      hint.textContent='拖动贴图，试试缩放和旋转。点「编辑」回到原选区。';
      copy.focus({preventScroll:true});
    } else {
      if(start&&copy.hasPointerCapture(start[2]))copy.releasePointerCapture(start[2]);
      start=null;
      animatePin(false);
      select(active);
      paint();
      board.focus({preventScroll:true});
    }
  }
  toggle.hidden=false;
  toggle.addEventListener('click',()=>{
    if (gesture) return;
    togglePin();
    demo.scrollIntoView({block:'nearest'});
  });
  function run(tool) {
    if(gesture)return;
    if(tool==='pin'||tool==='edit'){togglePin();return;}
    if(!pinbar.hidden){
      if(tool==='rotate')turn=(turn+1)%4;
      if(tool==='smaller')zoom=Math.max(3,zoom-1);
      if(tool==='larger')zoom=Math.min(10,zoom+1);
      renderPin();return;
    }
    if(tool==='reset')reset();
    else if(tool==='undo'&&history.length) { ({box,marks}=history.pop());paint(); }
    else if(messages[tool])select(tool);
  }
  for(const b of buttons)b.addEventListener('click',()=>run(b.dataset.tool));
  const point = e => {
    const r=board.getBoundingClientRect();
    return [Math.round(clamp((e.clientX-r.left)*W/r.width,0,W)),Math.round(clamp((e.clientY-r.top)*H/r.height,0,H))];
  };
  const cursors=[['nwse','ns','nesw'],['ew','','ew'],['nesw','ns','nwse']];
  function handleAt(x,y,touch) {
    const radius=Math.min(24,(touch?13:8)*W/board.getBoundingClientRect().width);
    const col=Math.round((x-box.x)*2/box.w),row=Math.round((y-box.y)*2/box.h);
    if(!cursors[row]?.[col]||Math.abs(x-box.x-col*box.w/2)>radius||Math.abs(y-box.y-row*box.h/2)>radius)return;
    return {col,row};
  }
  board.addEventListener('pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||gesture)return;
    if(!pinbar.hidden){togglePin();return;}
    const [x,y]=point(e);
    const outside=x<box.x||y<box.y||x>box.x+box.w||y>box.y+box.h;
    const handle=handleAt(x,y,e.pointerType==='touch');
    const kind=handle||outside?'crop':active;
    board.setPointerCapture(e.pointerId);
    gesture={kind,handle,x,y,X:x,Y:y,previous:box,n:marks.filter(m=>m.kind==='number').length+1};
    paint();
  });
  function move(e) {
    const [X,Y]=point(e);
    if(!gesture){
      if(!pinbar.hidden){board.style.cursor='pointer';return;}
      const hit=handleAt(X,Y,false);
      board.style.cursor=hit?cursors[hit.row][hit.col]+'-resize':'';
      return;
    }
    if(!board.hasPointerCapture(e.pointerId))return;
    const {kind,x,y,handle,previous:b}=gesture;
    Object.assign(gesture,{X,Y});
    if(handle){
      const {col,row}=handle;
      const left=col===0?clamp(b.x+X-x,0,b.x+b.w-82):b.x;
      const top=row===0?clamp(b.y+Y-y,0,b.y+b.h-55):b.y;
      const right=col===2?clamp(b.x+b.w+X-x,b.x+82,W):b.x+b.w;
      const bottom=row===2?clamp(b.y+b.h+Y-y,b.y+55,H):b.y+b.h;
      box=X===x&&Y===y?b:{x:left,y:top,w:right-left,h:bottom-top};
    } else if(kind==='crop') {
      const w=Math.abs(X-x),h=Math.abs(Y-y);
      box=w>=82&&h>=55?{x:Math.min(x,X),y:Math.min(y,Y),w,h}:b;
    }
    paint();
  }
  board.addEventListener('pointermove',move);
  board.addEventListener('pointerup',e=>{
    if(!gesture||!board.hasPointerCapture(e.pointerId))return;
    move(e);
    const {kind,x,y,X,Y,n,previous}=gesture;
    gesture=null;
    if(kind==='crop'&&box!==previous){
      const next=box;
      box=previous;remember();box=next;
    } else if(kind!=='crop'&&(kind==='number'||Math.hypot(X-x,Y-y)>6)){
      remember();marks=[...marks,{kind,x,y,X,Y,n}];
    }
    paint();
  });
  board.addEventListener('lostpointercapture',()=>{
    if(gesture){box=gesture.previous;gesture=null;paint();}
  });
  copy.addEventListener('lostpointercapture',()=>{start=null;});
  copy.addEventListener('pointerdown',e=>{
    if(e.button||!e.isPrimary||pinbar.hidden)return;
    pinMotion?.finish();
    const r=pin.getBoundingClientRect();
    start=[e.clientX-r.left,e.clientY-r.top,e.pointerId];copy.setPointerCapture(e.pointerId);
  });
  copy.addEventListener('pointermove',e=>{
    if(!start||!copy.hasPointerCapture(e.pointerId))return;
    const r=board.getBoundingClientRect();
    place(e.clientX-start[0]-r.left,e.clientY-start[1]-r.top);
  });
  copy.addEventListener('dblclick',togglePin);
  pin.querySelector('button').addEventListener('click',togglePin);
  demo.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||gesture)return;
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if((e.key==='Escape'||e.key.toLowerCase()==='e')&&!pinbar.hidden)togglePin();
    else if(e.key.toLowerCase()==='t'&&!e.repeat)togglePin();
    else if(delta){
      const step=e.shiftKey?10:1;
      const [dx,dy]=delta.map(v=>v*step);
      if(!pinbar.hidden)place(pin.offsetLeft+dx,pin.offsetTop+dy);
      else{
        if(!e.repeat)remember();
        box={...box,x:clamp(box.x+dx,0,W-box.w),y:clamp(box.y+dy,0,H-box.h)};
        paint();
      }
    } else return;
    e.preventDefault();
  });
  // 演示只向画布绘制临时帧。操作、重播和动画结束时，编辑稿和撤销记录保持原样。
  const replay=document.getElementById('demo-replay');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let frame=0;
  function setPlaying(playing) {
    demo.toggleAttribute('data-playing',playing);
    hint.setAttribute('aria-live',playing?'off':'polite');
    replay.setAttribute('aria-label',playing?'跳过演示':'重播演示');
    replay.querySelector('span').textContent=playing?'跳过演示':'重播演示';
    replay.querySelector('use').setAttribute('href',playing?'#skip':'#replay');
  }
  function finish() {
    if(!frame)return;
    cancelAnimationFrame(frame);
    frame=0;
    hint.textContent=messages[active];
    setPlaying(false);
    delete toolbar.dataset.step;
    demo.style.removeProperty('--progress');
    paint();
  }
  function play() {
    if(frame||!pinbar.hidden||gesture||reduced.matches||document.hidden)return;
    setPlaying(true);
    const start=performance.now();
    const captions={crop:'拖出选区，框住雪山和落日。',number:'点一下，给雪峰标上序号。',arrow:'拖出一支箭头，指向落日。'};
    const {x,y,w,h}=initialBox;
    const [arrow,number]=initialMarks;
    const smooth=t=>t*t*(3-2*t);
    const mix=(a,b,t)=>a+(b-a)*t;
    function draw(now) {
      const elapsed=now-start;
      if(elapsed>=4400){finish();return;}
      const phase=(from,to)=>clamp((elapsed-from)/(to-from),0,1);
      const enter=smooth(phase(0,430));
      const crop=smooth(phase(430,1620));
      const moveToBadge=smooth(phase(1690,2280));
      const badge=phase(2280,2560);
      const moveToArrow=smooth(phase(2540,3030));
      const line=smooth(phase(3030,3550));
      const fade=smooth(phase(3660,4070));
      const sweep=smooth(phase(3670,4400));
      const rect={x,y,w:Math.round(w*crop),h:Math.round(h*crop)};
      const marks=[];
      if(badge>0)marks.push({...number,scale:1-Math.cos(badge*5)*Math.pow(1-badge,2)});
      if(line>0)marks.push({...arrow,X:mix(arrow.x,arrow.X,line),Y:mix(arrow.y,arrow.Y,line)});
      const step=elapsed<1690?'crop':elapsed<2540?'number':'arrow';
      if(toolbar.dataset.step!==step){
        toolbar.dataset.step=step;
        hint.textContent=captions[step];
      }
      demo.style.setProperty('--progress',phase(0,4400));
      paint(rect,marks);
      ctx.save();
      // 游标使用和标注相同的像素坐标，缩放或改变设备方向时仍贴合选区。
      let u=rect.x+rect.w, v=rect.y+rect.h;
      if(enter<1){
        u=mix(x+115,x,enter);
        v=mix(y+86,y,enter);
      }else if(moveToBadge>0){
        u=mix(mix(u,number.x,moveToBadge),arrow.x,moveToArrow)+(arrow.X-arrow.x)*line;
        v=mix(mix(v,number.y,moveToBadge),arrow.y,moveToArrow)+(arrow.Y-arrow.y)*line;
        v+=Math.sin(moveToBadge*Math.PI)*-78+Math.sin(moveToArrow*Math.PI)*42;
      }
      ctx.translate(u,v);
      ctx.globalAlpha=(1-fade)*Math.min(1,enter*5);
      ctx.lineWidth=3;
      ctx.strokeStyle='white';
      ctx.shadowColor='#17256b';
      ctx.shadowBlur=8;
      if(crop<1){
        ctx.stroke(new Path2D('M-23 0H-5M5 0H23M0-23V-5M0 5V23'));
        ctx.beginPath();ctx.arc(0,0,13,0,Math.PI*2);ctx.stroke();
      }else{
        const cursor=new Path2D('M0 0 13 40 20 26 30 40 37 35 26 22 41 19Z');
        ctx.fillStyle='#142453';ctx.lineJoin='round';ctx.fill(cursor);ctx.stroke(cursor);
      }
      const pulse=elapsed<1690?phase(400,800):elapsed<3030?phase(2280,2660):phase(3550,3960);
      if(pulse>0&&pulse<1){
        ctx.globalAlpha=1-pulse;ctx.beginPath();ctx.arc(0,0,8+pulse*42,0,Math.PI*2);ctx.stroke();
      }
      ctx.restore();
      if(sweep>0){
        ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
        const left=x-160+sweep*(w+360);
        const gleam=ctx.createLinearGradient(left,0,left+135,45);
        gleam.addColorStop(0,'#ffffff00');gleam.addColorStop(.9,'#b1f8ff63');gleam.addColorStop(1,'#ffffff00');
        ctx.fillStyle=gleam;ctx.fillRect(x,y,w,h);ctx.restore();
      }
      frame=requestAnimationFrame(draw);
    }
    frame=requestAnimationFrame(draw);
  }
  for(const el of [demo,toggle]){
    for(const event of ['pointerdown','keydown','focusin','click'])el.addEventListener(event,finish,true);
  }
  replay.addEventListener('click',()=>frame?finish():play());
  reduced.addEventListener('change',()=>{
    if(reduced.matches){finish();pinMotion?.finish();}
    replay.hidden=reduced.matches||!pinbar.hidden;
  });
  document.addEventListener('visibilitychange',()=>{ if(document.hidden)finish(); });
  replay.hidden=reduced.matches;
  reset();
  play();
})();
