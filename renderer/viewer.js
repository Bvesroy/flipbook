pdfjsLib.GlobalWorkerOptions.workerSrc='vendor/pdf.worker.min.js';

let PDF=null,total=0,flip=null,aspect=1;
let muted=false,audioCtx=null,dmMode=parseInt(localStorage.getItem('flipbookDM')||'0');
const $=id=>document.getElementById(id);
const US=$('us'),VW=$('vw'),LD=$('ld'),LT=$('lt'),PF=$('pf');
const PI=$('pi'),TP=$('tp'),BB=$('bb'),BE=$('book');

function playFlipSound(){
  if(muted)return;
  try{
    if(!audioCtx)audioCtx=new(window.AudioContext||window.webkitAudioContext)();
    const d=audioCtx.createBuffer(1,audioCtx.sampleRate*0.12,audioCtx.sampleRate);
    const b=d.getChannelData(0);
    for(let i=0;i<b.length;i++)b[i]=(Math.random()*2-1)*Math.exp(-i/(audioCtx.sampleRate*0.02));
    const s=audioCtx.createBufferSource();
    s.buffer=d;
    const f=audioCtx.createBiquadFilter();
    f.type='bandpass';f.frequency.value=800;f.Q.value=0.5;
    const g=audioCtx.createGain();
    g.gain.value=0.3;
    s.connect(f).connect(g).connect(audioCtx.destination);
    s.start();
  }catch(e){}
}

function showToast(msg){
  let t=$('toast');
  if(!t){t=document.createElement('div');t.id='toast';document.body.appendChild(t)}
  t.textContent=msg;
  requestAnimationFrame(()=>t.classList.add('on'));
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>t.classList.remove('on'),3500);
}

let toastTimer=null;
function setDMMode(mode){
  dmMode=mode;
  VW.classList.remove('dm-invert','dm-charcoal');
  if(mode===1)VW.classList.add('dm-invert');
  if(mode===2)VW.classList.add('dm-charcoal');
  $('dmBtn').textContent=mode===0?'☀️':mode===1?'🌙':'🌘';
  localStorage.setItem('flipbookDM',String(mode));
}

$('muteBtn').addEventListener('click',()=>{
  muted=!muted;
  $('muteBtn').textContent=muted?'🔇':'🔊';
});
$('dmBtn').addEventListener('click',()=>setDMMode((dmMode+1)%3));

if(dmMode)setDMMode(dmMode);
else if(window.matchMedia('(prefers-color-scheme:dark)').matches)setDMMode(1);

document.addEventListener('dragover',e=>e.preventDefault());
document.addEventListener('drop',e=>{e.preventDefault();
  if(VW.style.display!=='flex')return;
  const f=e.dataTransfer.files[0];if(f&&f.type==='application/pdf')loadPDF(f)});
$('dz').addEventListener('click',()=>$('fi').click());
$('fi').addEventListener('change',e=>{if(e.target.files[0])loadPDF(e.target.files[0])});
$('dz').addEventListener('dragover',e=>{e.preventDefault();$('dz').classList.add('drag-over')});
$('dz').addEventListener('dragleave',()=>$('dz').classList.remove('drag-over'));
$('dz').addEventListener('drop',e=>{e.preventDefault();$('dz').classList.remove('drag-over');
  const f=e.dataTransfer.files[0];if(f&&f.type==='application/pdf')loadPDF(f)});

async function loadPDF(file){
  PF.style.width='0%';LD.classList.add('act');LT.textContent='Loading PDF...';
  try{
    if(flip){flip.destroy();flip=null}
    BE.innerHTML='';

    const buf=await file.arrayBuffer();
    PDF=await pdfjsLib.getDocument({data:buf}).promise;
    total=PDF.numPages;
    TP.textContent=`/ ${total}`;PI.max=total;PI.value=1;

    const pg1=await PDF.getPage(1);
    const vp1=pg1.getViewport({scale:1});
    aspect=vp1.height/vp1.width;

    const renderScale=2.5,pageEls=[];
    for(let i=0;i<total;i++){
      PF.style.width=`${((i+1)/total)*100}%`;
      if(i%5===0)LT.textContent=`Rendering ${i+1} of ${total}...`;
      await new Promise(r=>setTimeout(r,0));
      const pg=await PDF.getPage(i+1);
      const vp=pg.getViewport({scale:renderScale});
      const c=document.createElement('canvas');
      c.width=vp.width;c.height=vp.height;
      await pg.render({canvasContext:c.getContext('2d'),viewport:vp}).promise;
      const div=document.createElement('div');
      div.className='page';
      if(i===0||i===total-1)div.dataset.density='hard';
      div.appendChild(c);
      BE.appendChild(div);
      pageEls.push(div);
    }

    LT.textContent='Building flipbook...';await new Promise(r=>setTimeout(r,50));

    US.style.display='none';
    VW.style.display='flex';

    const rect=BE.getBoundingClientRect();
    let bw=rect.width-20,bh=rect.height;
    const r=aspect;
    if(bh/r>bw)bh=bw*r;
    else bw=bh/r;

    flip=new St.PageFlip(BE,{
      width:bw,height:bh,
      size:'stretch',
      drawShadow:true,
      flippingTime:500,
      startPage:0,
      showCover:false,
      swipeDistance:20,
      clickEvent:true,
      disableFlipByClick:false,
      mobileScrollSupport:true,
      usePortrait:false,
      maxShadowOpacity:0.7,
      minFlipWidth:40
    });

    flip.loadFromHTML(BE.querySelectorAll('.page'));

    flip.on('flip',()=>{
      if(!flip)return;
      playFlipSound();
      const p=flip.getCurrentPageIndex();
      PI.value=Math.min(p+1,total);
      dots();
    });

    flip.on('changeState',()=>{
      if(!flip)return;
      const p=flip.getCurrentPageIndex();
      PI.value=Math.min(p+1,total);
      dots();
    });

    LD.classList.remove('act');
    dots();
  }catch(err){
    LD.classList.remove('act');
    showToast('Error: '+err.message);
    console.error(err);
  }
}

function dots(){
  if(!flip)return;
  const idx=flip.getCurrentPageIndex();
  const n=Math.ceil(total/2),cur=Math.floor(idx/2);
  let h='';
  for(let i=0;i<n;i++)h+=`<button class="td${i===cur?' act':''}" data-i="${i}"></button>`;
  BB.innerHTML=h;
  BB.querySelectorAll('.td').forEach(el=>{
    el.addEventListener('click',()=>{if(flip)flip.flipToPage(parseInt(el.dataset.i)*2)});
  });
}

$('prevBtn').addEventListener('click',()=>flip&&flip.flipPrev());
$('nextBtn').addEventListener('click',()=>flip&&flip.flipNext());
$('navPrev').addEventListener('click',()=>flip&&flip.flipPrev());
$('navNext').addEventListener('click',()=>flip&&flip.flipNext());
$('uploadBtn').addEventListener('click',()=>$('fi').click());
$('fitBtn').addEventListener('click',()=>{
  if(!flip)return;
  const rect=BE.getBoundingClientRect();
  let bw=rect.width-20,bh=rect.height;
  if(bh/aspect>bw)bh=bw*aspect;
  else bw=bh/aspect;
  flip.update({width:bw,height:bh});
});

PI.addEventListener('change',()=>{
  if(!flip)return;
  const v=parseInt(PI.value);
  if(!isNaN(v)&&v>=1&&v<=total)flip.flipToPage(v-1);
});
PI.addEventListener('focus',()=>PI.select());

document.addEventListener('keydown',e=>{
  if(VW.style.display==='none'||e.target.tagName==='INPUT'||!flip)return;
  switch(e.key){
    case'ArrowRight':case'ArrowDown':e.preventDefault();flip.flipNext();break;
    case'ArrowLeft':case'ArrowUp':e.preventDefault();flip.flipPrev();break;
    case'Home':e.preventDefault();flip.flipToPage(0);break;
    case'End':e.preventDefault();flip.flipToPage(total-1);break;
    case'f':fs();break;
    case'Escape':if(document.fullscreenElement)document.exitFullscreen();break;
  }
});

function fs(){
  if(!document.fullscreenElement)document.documentElement.requestFullscreen().catch(()=>{});
  else document.exitFullscreen().catch(()=>{});
}
$('fsBtn').addEventListener('click',fs);
document.addEventListener('fullscreenchange',()=>VW.classList.toggle('fs',!!document.fullscreenElement));

let rt;
window.addEventListener('resize',()=>{
  clearTimeout(rt);rt=setTimeout(()=>{
    if(!flip)return;
    const rect=BE.getBoundingClientRect();
    let bw=rect.width-20,bh=rect.height;
    if(bh/aspect>bw)bh=bw*aspect;
    else bw=bh/aspect;
    flip.update({width:bw,height:bh});
  },200);
});

console.log('FlipBook ready — drop a PDF');
