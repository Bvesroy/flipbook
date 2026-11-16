pdfjsLib.GlobalWorkerOptions.workerSrc='vendor/pdf.worker.min.js';

let PDF=null,total=0,flip=null,aspect=1;
let muted=false,audioCtx=null,dmMode=parseInt(localStorage.getItem('flipbookDM')||'0');
const $=id=>document.getElementById(id);
const US=$('us'),VW=$('vw'),LD=$('ld'),LT=$('lt'),PF=$('pf');
const PI=$('pi'),TP=$('tp'),BB=$('bb');
// BE is reassigned in closeReader because page-flip removes the container.
let BE=$('book');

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
  const f=e.dataTransfer.files[0];if(f&&f.type==='application/pdf')loadPDF(f).catch(()=>{})});
$('dz').addEventListener('click',()=>$('fi').click());
$('fi').addEventListener('change',e=>{if(e.target.files[0])loadPDF(e.target.files[0]).catch(()=>{})});
$('dz').addEventListener('dragover',e=>{e.preventDefault();$('dz').classList.add('drag-over')});
$('dz').addEventListener('dragleave',()=>$('dz').classList.remove('drag-over'));
$('dz').addEventListener('drop',e=>{e.preventDefault();$('dz').classList.remove('drag-over');
  const f=e.dataTransfer.files[0];if(f&&f.type==='application/pdf')loadPDF(f).catch(()=>{})});

async function loadPDF(file){
  const buf=await file.arrayBuffer();
  return renderPDF(buf,{title:file.name});
}

async function loadBook(bookId){
  const book=await window.flipbook.openBook(bookId);
  if(!book)throw new Error('Book not found');
  const buf=await window.flipbook.readFile(book.id);
  return renderPDF(buf,book);
}

let currentBookId=null,saveTimer=null,pendingPage=null;
let sessionStartedAt=null,lastSavedPage=null;

function queueProgressSave(page){
  if(currentBookId==null)return;
  pendingPage=page;
  clearTimeout(saveTimer);
  saveTimer=setTimeout(()=>{
    if(currentBookId!=null&&pendingPage!=null)flushProgressSave();
  },1200);
}

function flushProgressSave(){
  if(saveTimer){clearTimeout(saveTimer);saveTimer=null}
  if(currentBookId!=null&&pendingPage!=null){
    if(pendingPage!==lastSavedPage){
      lastSavedPage=pendingPage;
      window.flipbook.saveProgress(currentBookId,pendingPage,sessionStartedAt||undefined).catch(()=>{});
    }
  }
  pendingPage=null;
}

async function renderPDF(buf,book){
  currentBookId=book&&book.id!=null?book.id:null;
  sessionStartedAt=new Date().toISOString();
  lastSavedPage=null;
  PF.style.width='0%';LD.classList.add('act');LT.textContent='Loading PDF...';
  try{
    if(flip){try{flip.destroy()}catch(e){}flip=null}
    // page-flip's destroy() removes the container; make sure we have a live one.
    BE=document.getElementById('book');
    if(!BE){
      BE=document.createElement('div');
      BE.id='book';
      const bc=document.getElementById('bc');
      if(bc)bc.appendChild(BE);
    }
    BE.innerHTML='';

    PDF=await pdfjsLib.getDocument({data:buf}).promise;
    total=PDF.numPages;
    TP.textContent=`/ ${total}`;PI.max=total;PI.value=1;

    const pg1=await PDF.getPage(1);
    const vp1=pg1.getViewport({scale:1});
    aspect=vp1.height/vp1.width;

    // Render at (roughly) the on-screen size, not a fixed 2.5x. During a page
    // flip the pages are composited as CSS-clipped transforms, so oversized
    // canvases are re-rasterised at texture size every frame — that is what
    // made turns stall on longer documents. Still oversample for HiDPI.
    const dpr=Math.min(window.devicePixelRatio||1,2);
    const targetCssWidth=Math.max(480,Math.min(900,Math.round(window.innerWidth*0.45)));
    const renderScale=Math.min(2.2,Math.max(1.35,(targetCssWidth*dpr)/Math.max(1,vp1.width)));
    const pageEls=[];
    for(let i=0;i<total;i++){
      PF.style.width=`${((i+1)/total)*100}%`;
      if(i%5===0)LT.textContent=`Rendering ${i+1} of ${total}...`;
      await new Promise(r=>setTimeout(r,0));
      const pg=await PDF.getPage(i+1);
      const vp=pg.getViewport({scale:renderScale});
      const c=document.createElement('canvas');
      c.width=Math.round(vp.width);c.height=Math.round(vp.height);
      await pg.render({canvasContext:c.getContext('2d',{alpha:false}),viewport:vp}).promise;
      pg.cleanup();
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

    let lastUI=null;
    function syncPageUI(markDotsOnly=false){
      if(!flip)return;
      const p=flip.getCurrentPageIndex();
      if(p===lastUI)return;
      lastUI=p;
      if(PI.value!==String(Math.min(p+1,total)))PI.value=Math.min(p+1,total);
      updateDots(p);
      if(currentBookId!=null)queueProgressSave(p+1);
    }

    flip.on('flip',()=>{
      playFlipSound();
      syncPageUI();
    });

    flip.on('changeState',()=>syncPageUI());

    // Resume where reading stopped last time. book.resumePage comes from the
    // reading_history log, falling back to books.last_page on the main side.
    const resumePage=(book&&(book.resumePage||book.lastPage))||1;
    if(resumePage>1){
      const target=Math.min(resumePage,total);
      setTimeout(()=>{
        if(!flip)return;
        goToPage(target-1);
        LT.textContent=`Resumed at page ${target}`;
        window.showToast&&window.showToast(`Resumed at page ${target}`);
      },80);
    }

    LD.classList.remove('act');
    dots();
    if (currentBookId != null && window.Annotations && window.Annotations.open) {
      window.Annotations.open(currentBookId, pageEls);
    } else if (window.Annotations && window.Annotations.align) {
      window.Annotations.align();
    }
  }catch(err){
    LD.classList.remove('act');
    window.showToast('Error: '+err.message);
    console.error(err);
    throw err;
  }
}

window.openReader=async function(bookId){
  VW.style.display='flex';
  try{
    await loadBook(bookId);
    if(typeof window.ReaderPanel==='object'&&window.ReaderPanel.open)window.ReaderPanel.open(bookId);
    return true;
  }catch(err){
    VW.style.display='none';
    return false;
  }
};

window.closeReader=function(){
  flushProgressSave();
  if(window.Annotations&&window.Annotations.close)window.Annotations.close();
  // St.PageFlip's destroy() removes the flip container element itself, so the
  // #book node has to be recreated afterwards or the reader can never open a
  // second book. Reset BE to the live node each time.
  if(flip){try{flip.destroy()}catch(e){}flip=null}
  const oldBook=document.getElementById('book');
  if(oldBook){
    oldBook.innerHTML='';
  }else{
    const fresh=document.createElement('div');
    fresh.id='book';
    const bc=document.getElementById('bc');
    if(bc)bc.appendChild(fresh);
  }
  BE=document.getElementById('book');
  total=0;PDF=null;aspect=1;
  if(BB)BB.innerHTML='';
  dotEls=[];dotsForTotal=-1;
  currentBookId=null;
  if(typeof window.ReaderPanel==='object'&&window.ReaderPanel.close)window.ReaderPanel.close();
  if(typeof window.refreshLibrary==='function')window.refreshLibrary();
  const libEl=document.getElementById('lib');
  if(libEl)libEl.style.display='flex';
  VW.style.display='none';
};

window.readerPage=function(){
  return flip?flip.getCurrentPageIndex()+1:1;
};

// Page navigation shim. The bundled page-flip build exposes `flip(page)`;
// other builds ship `flipToPage`. Resume, the dots, the page input and
// Home/End all route through here so they work either way.
function goToPage(zeroBasedIndex){
  if(!flip)return;
  const idx=Math.max(0,Math.min(zeroBasedIndex,total-1));
  if(typeof flip.flipToPage==='function')flip.flipToPage(idx);
  else if(typeof flip.flip==='function')flip.flip(idx);
  else if(typeof flip.turnToPage==='function')flip.turnToPage(idx);
}

window.readerGoTo=function(page){
  if(!flip)return;
  const p=Math.max(1,Math.min(parseInt(page)||1,total));
  goToPage(p-1);
};

$('backBtn').addEventListener('click',()=>window.closeReader());

// Build the progress dots once per book, then only move the active class.
// Rebuilding innerHTML on every flip tick forced a full layout during the
// animation, which is what made page turns stutter.
let dotEls=[];
let dotsForTotal=-1;

function buildDots(){
  if(dotsForTotal===total)return;
  dotsForTotal=total;
  const n=Math.ceil(total/2);
  if(n>120){
    // Long books: a dot per spread becomes noise and costs layout. Hide them.
    BB.innerHTML='';
    dotEls=[];
    return;
  }
  const frag=document.createDocumentFragment();
  dotEls=[];
  for(let i=0;i<n;i++){
    const b=document.createElement('button');
    b.className='td';
    b.dataset.i=String(i);
    frag.appendChild(b);
    dotEls.push(b);
  }
  BB.innerHTML='';
  BB.appendChild(frag);
}

BB.addEventListener('click',e=>{
  const t=e.target.closest('.td');
  if(!t||!flip)return;
  goToPage(parseInt(t.dataset.i)*2);
});

function updateDots(idx){
  buildDots();
  if(!dotEls.length)return;
  const cur=Math.floor(idx/2);
  for(let i=0;i<dotEls.length;i++){
    const on=i===cur;
    if(dotEls[i].classList.contains('act')!==on)dotEls[i].classList.toggle('act',on);
  }
}

function dots(){
  if(!flip)return;
  updateDots(flip.getCurrentPageIndex());
}

$('prevBtn').addEventListener('click',()=>flip&&flip.flipPrev());
$('nextBtn').addEventListener('click',()=>flip&&flip.flipNext());
$('navPrev').addEventListener('click',()=>flip&&flip.flipPrev());
$('navNext').addEventListener('click',()=>flip&&flip.flipNext());
$('uploadBtn').addEventListener('click',()=>$('fi').click());
$('fitBtn').addEventListener('click',()=>{
  if(!flip)return;
  refit();
});

PI.addEventListener('change',()=>{
  if(!flip)return;
  const v=parseInt(PI.value);
  if(!isNaN(v)&&v>=1&&v<=total)goToPage(v-1);
});
PI.addEventListener('focus',()=>PI.select());

document.addEventListener('keydown',e=>{
  if(VW.style.display==='none'||e.target.tagName==='INPUT'||e.target.tagName==='TEXTAREA'||!flip)return;
  switch(e.key){
    case'ArrowRight':case'ArrowDown':e.preventDefault();flip.flipNext();break;
    case'ArrowLeft':case'ArrowUp':e.preventDefault();flip.flipPrev();break;
    case'Home':e.preventDefault();goToPage(0);break;
    case'End':e.preventDefault();goToPage(total-1);break;
    case'f':fs();break;
    case'Escape':if(document.fullscreenElement)document.exitFullscreen();break;
  }
});

function fs(){
  if(!document.fullscreenElement)document.documentElement.requestFullscreen().catch(()=>{});
  else document.exitFullscreen().catch(()=>{});
}
$('fsBtn').addEventListener('click',fs);

// Refit the flipbook whenever the available viewport changes (entering or
// leaving fullscreen, window resize). Fullscreen reclaims the 52px top bar,
// so without this the pages stayed at their windowed size.
function refit(){
  if(!flip)return;
  const rect=BE.getBoundingClientRect();
  let bw=rect.width-20,bh=rect.height;
  if(bh/aspect>bw)bh=bw*aspect;
  else bw=bh/aspect;
  if(bw>0&&bh>0)flip.update({width:bw,height:bh});
}

document.addEventListener('fullscreenchange',()=>{
  const on=!!document.fullscreenElement;
  VW.classList.toggle('fs',on);
  VW.classList.remove('edge-top','edge-bottom');
  // Let the layout settle (padding removal) before refitting.
  requestAnimationFrame(()=>{refit();setTimeout(refit,80)});
  if(window.Annotations&&window.Annotations.align){
    setTimeout(()=>window.Annotations.align(),120);
  }
});

// Edge-triggered chrome reveal. The whole viewport no longer reacts to hover,
// so toolbars stay hidden while reading and only appear from the top or bottom
// edge band.
let edgeTimer=null;
VW.addEventListener('mousemove',e=>{
  if(!VW.classList.contains('fs'))return;
  const h=window.innerHeight;
  const band=Math.max(48,Math.round(h*0.07));
  const top=e.clientY<=band;
  const bottom=e.clientY>=h-band;
  const on=top||bottom;
  if(on){
    if(edgeTimer){clearTimeout(edgeTimer);edgeTimer=null}
    VW.classList.toggle('edge-top',top);
    VW.classList.toggle('edge-bottom',bottom);
  }else if(!edgeTimer){
    // Hide after a short grace period so moving along the bar does not flicker.
    edgeTimer=setTimeout(()=>{
      edgeTimer=null;
      if(VW.classList.contains('fs'))VW.classList.remove('edge-top','edge-bottom');
    },900);
  }
});

// Keep the chrome open while the pointer is actually on it.
['tb','bb'].forEach(id=>{
  const el=$(id);
  if(!el)return;
  el.addEventListener('mouseenter',()=>{
    if(edgeTimer){clearTimeout(edgeTimer);edgeTimer=null}
    if(!VW.classList.contains('fs'))return;
    VW.classList.toggle('edge-top',id==='tb');
    VW.classList.toggle('edge-bottom',id==='bb');
  });
});

let rt;
window.addEventListener('resize',()=>{
  clearTimeout(rt);rt=setTimeout(()=>{
    if(!flip)return;
    refit();
    if(window.Annotations&&window.Annotations.align)window.Annotations.align();
  },200);
});

console.log('FlipBook ready — drop a PDF');

// Never lose the last position: flush the pending history write when the
// window is closing.
window.addEventListener('beforeunload',()=>{flushProgressSave()});
window.addEventListener('blur',()=>{flushProgressSave()});
