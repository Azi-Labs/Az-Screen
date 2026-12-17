/* 仅操作此页绘制的插画，无需读取屏幕或剪贴板。 */
(() => {
  const demo = document.querySelector('.az-demo');
  if (!demo) return;
  const tools = [
    ['crop','框选','M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M7 8h10v8H7z'],
    ['arrow','箭头','M4 20 20 4M8 4h12v12'],
    ['number','序号','M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M10 10l2-2v8m-2 0h4'],
    ['mask','实色遮挡','M3 5h18v14H3zM3 12l7-7M4 19 18 5m-6 14 9-9'],
    ['undo','撤销','M3 11h11a6 6 0 0 1 6 6M9 5l-6 6 6 6'],
    ['reset','重新开始','M4 10a8 8 0 1 1 1 7M4 4v6h6'],
    ['pin','贴图','M14 3l7 7m-2-2-5 6-.5 4.5-8-8L10 10l6-5M9 15l-6 6'],
  ];
  const icon = path => `<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  const controls = tools.map(([id,name,path]) =>
    `${id==='pin'?'<output aria-label="选区尺寸"></output>':''}<button type="button" data-tool="${id}" class="${id==='pin'?'stick':''}" aria-label="${name}" title="${name}">${icon(path)}${id==='pin'?'<span>贴图</span>':''}</button>`
  );
  demo.innerHTML = `<div class="shot-tools" role="group" aria-label="标注工具">${controls.join('')}</div>
    <div class="shot-frame"><canvas width="960" height="570" aria-label="拖动框选或标注示例图，方向键移动选区，按 T 贴图" tabindex="0"></canvas>
      <div class="float-shot" hidden><canvas tabindex="0" aria-label="贴图，可拖动或用方向键移动"></canvas><button aria-label="收起贴图" type="button">${icon('M5 5l14 14M19 5 5 19')}</button></div>
    </div><p class="hint" role="status"></p>`;
  const board = demo.querySelector('canvas'), ctx = board.getContext('2d');
  const pin = demo.querySelector('.float-shot'), copy = pin.querySelector('canvas');
  const hint = demo.querySelector('.hint'), size = demo.querySelector('output');
  const paper = document.createElement('canvas'), base = document.createElement('canvas');
  const W = paper.width = base.width = board.width, H = paper.height = base.height = board.height;
  const g = base.getContext('2d'), pen = paper.getContext('2d');
  const clamp = (x,min,max) => Math.max(min,Math.min(x,max));

  // 雪峰、日落、松树和湖面始终以同一尺寸绘制，贴图只裁原图。
  function landscape() {
    const fill = (color,path) => { g.fillStyle=color; g.fill(new Path2D(path)); };
    const sky = g.createLinearGradient(0,0,0,421);
    ['#6492f2','#b9caff','#ffdfd1','#fda880'].forEach((c,i)=>sky.addColorStop(i/3,c));
    g.fillStyle=sky; g.fillRect(0,0,W,H);
    const glow=g.createRadialGradient(636,186,31,636,186,210);
    glow.addColorStop(0,'#ffcd997d'); glow.addColorStop(1,'#fff4a400');
    g.fillStyle=glow; g.fillRect(390,0,520,430);
    g.beginPath(); g.arc(636,186,55,0,Math.PI*2); g.fillStyle='#fff7c6'; g.fill();
    fill('#ffffff65','M-20 135Q66 117 156 133L311 141H-20M618 226Q799 204 887 228L1010 234H604');
    fill('#b0a9dd','M0 325L90 204 142 228 189 194 356 296 480 223 571 281 713 208 744 221 841 142 972 214V410H0Z');
    fill('#767fcd','M0 315L114 270 194 198 234 228 345 116 481 264 517 240 636 322 760 269 880 197 990 310V445H0Z');
    fill('#4856ab','M345 116L376 223 346 250 380 289 340 340 600 362 517 240 481 264Z');
    fill('#fff2f1','M241 221L345 116 430 208 372 172 376 194 344 166 303 211 307 184Z');
    fill('#cabde5','M345 116L430 208 372 172 376 194 357 178Z');
    fill('#4955aa','M0 191Q128 307 254 309T515 364Q701 330 960 229V411H0Z');
    fill('#2a3884','M0 284Q236 318 361 393Q579 390 720 345T960 289V407H0Z');
    const water=g.createLinearGradient(0,390,0,H);
    water.addColorStop(0,'#f6bec7'); water.addColorStop(.16,'#809ee4'); water.addColorStop(1,'#385cbe');
    g.fillStyle=water;g.fillRect(0,390,W,H-390);
    for(let i=0;i<28;i++){
      g.fillStyle=i%3?'#ffdfbd86':'#fffcde9d';
      g.fillRect(590+Math.cos(i*3.5)*54,391+i*5.2,12+Math.sin(i*.59)*25+41,2+i%3);
    }
    fill('#192c72','M0 388Q196 396 352 430T644 570H0ZM960 366Q827 367 758 416L960 432Z');
    for(let i=0;i<55;i++){
      const x=i*17.8;
      if(x>360&&x<785)continue;
      const y=x>780?418-0.18*(x-780):408+x*.109;
      const h=28+53*(1+Math.cos(i*5.7))*.5+Math.max(0,110-x)*.9;
      g.save();g.translate(x,y);g.scale(h/100,h/100);
      fill('#162761','M0-100L-15-60H-9L-22-32H-13L-30 0H30L13-32H22L9-60H15Z');
      g.restore();
    }
    fill('#102251','M0 443Q140 440 220 491T530 570H0ZM960 457Q837 458 674 570H960Z');
    for (const [x,y,z] of [[477,101,1],[514,87,.65],[537,118,.76]]) {
      g.save();g.translate(x,y);g.scale(z,z);
      fill('#3c5597','M-15-5Q-6-7 0 0Q8-10 18-9Q4-5 0 5Q-6-3-15-5');g.restore();
    }
  }
  landscape();
  const messages = {
    crop:'拖出一个新选区，或用方向键微调位置。',
    arrow:'拖动添加箭头，点「贴图」把选区贴出来。',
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
  function reset() {
    box={x:137,y:70,w:666,h:388};
    marks=[{kind:'arrow',x:520,y:287,X:601,Y:239},{kind:'number',x:239,y:156,n:1}];
    history=[];gesture=null;pin.hidden=true;
    select('arrow');paint();
  }
  function mark({kind,x,y,X,Y,n}) {
    pen.save();
    pen.fillStyle='#ff4949'; pen.lineJoin='round';
    if (kind==='arrow') {
      const d=Math.hypot(X-x,Y-y),h=Math.min(29,d*.5);
      pen.translate(x,y);pen.rotate(Math.atan2(Y-y,X-x));
      pen.beginPath();pen.moveTo(0,-2);
      for(const [a,b] of [[d-h*.82,-6],[d-h,-14],[d,0],[d-h,14],[d-h*.82,6],[0,2]]) pen.lineTo(a,b);
      pen.closePath();pen.fill();
    } else if (kind==='number') {
      pen.beginPath();pen.arc(x,y,21,0,2*Math.PI);pen.fill();
      pen.lineWidth=3;pen.strokeStyle='white';pen.stroke();
      pen.fillStyle='white'; pen.font='bold 25px sans-serif';pen.textBaseline='middle';pen.textAlign='center';pen.fillText(n,x,y+1);
    } else { pen.fillStyle='#142141';pen.fillRect(x,y,X-x,Y-y); }
    pen.restore();
  }

  function paint() {
    const {x,y,w,h}=box;
    pen.drawImage(base,0,0);pen.save();pen.beginPath();pen.rect(x,y,w,h);pen.clip();
    marks.forEach(mark);
    if(gesture&&gesture.kind!=='crop')mark(gesture);
    pen.restore();
    ctx.drawImage(paper,0,0);
    ctx.beginPath();ctx.rect(0,0,W,H);ctx.rect(x,y,w,h);ctx.fillStyle='#070f31a1';ctx.fill('evenodd');
    ctx.lineWidth=3;ctx.strokeStyle='#f8fcff';ctx.strokeRect(x,y,w,h);
    ctx.fillStyle='white';ctx.strokeStyle='#3660ef';ctx.lineWidth=2;
    for(const a of [x,x+w/2,x+w])for(const b of [y,y+h/2,y+h]){
      if(a===x+w/2&&b===y+h/2)continue;
      ctx.fillRect(a-6,b-6,12,12);ctx.strokeRect(a-6,b-6,12,12);
    }
    size.value=w+' × '+h;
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
  function togglePin() {
    if (pin.hidden) {
      const {x,y,w,h}=box;
      copy.width=w; copy.height=h;
      copy.getContext('2d').drawImage(paper,x,y,w,h,0,0,w,h);
      pin.hidden=false;
      const r=board.getBoundingClientRect();
      const scale=Math.min((r.width*.57-4)/w,(r.height*.75-4)/h);
      pin.style.width=100*(w*scale+4)/r.width+'%';
      pin.style.height=100*(h*scale+4)/r.height+'%';
      place(r.width*.35,r.height*.27);
      hint.textContent='拖动贴图对照，双击或点右上角返回编辑。';
      copy.focus({preventScroll:true});
    } else {
      pin.hidden=true;
      select(active);
      board.focus({preventScroll:true});
    }
  }
  function run(tool) {
    if(gesture)return;
    if(tool==='pin'){ togglePin();return; }
    if(!pin.hidden)togglePin();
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
    if(!pin.hidden){togglePin();return;}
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
  let start;
  copy.addEventListener('pointerdown',e=>{
    if(e.button||!e.isPrimary)return;
    const r=pin.getBoundingClientRect();
    start=[e.clientX-r.left,e.clientY-r.top];copy.setPointerCapture(e.pointerId);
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
    if(e.key==='Escape'&&!pin.hidden)togglePin();
    else if(e.key.toLowerCase()==='t')togglePin();
    else if(delta){
      const step=e.shiftKey?10:1;
      const [dx,dy]=delta.map(v=>v*step);
      if(!pin.hidden)place(pin.offsetLeft+dx,pin.offsetTop+dy);
      else{
        if(!e.repeat)remember();
        box={...box,x:clamp(box.x+dx,0,W-box.w),y:clamp(box.y+dy,0,H-box.h)};
        paint();
      }
    } else return;
    e.preventDefault();
  });
  reset();
})();
