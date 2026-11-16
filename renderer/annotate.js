// renderer/annotate.js — annotation overlays in the reader
// Tool: highlight / underline / freehand / sticky. Persisted as per-book sidecar JSON
// via window.flipbook.annotations (IPC -> main/annotations.js). Coords are page-space 0..1.
// The reader owns entering and leaving annotate mode; this module owns the drawing.
(() => {
  const $ = (id) => document.getElementById(id);
  const TOOL = $('anToolbar');
  const COLOR = $('anColor');
  const VW = $('reader');

  let bookId = null;
  let pageEls = [];          // .page divs, index = page-1
  let overlays = [];         // parallel overlay canvases
  let stickyEls = [];        // parallel sticky-label holders
  let annotations = [];      // [{id,page,type,data}]
  let mode = null;           // highlight|underline|freehand|sticky|null
  let color = '#ffeb3b';
  let saveTimer = null;
  let dirty = false;

  // ---- in-progress shape state ----
  let drawing = null;        // {page, x0,y0, x1,y1, points:[], kind}
  const DPR = Math.max(1, Math.min(2, window.devicePixelRatio || 1));

  // ---- size a single overlay to its page ----
  function sizeOverlay(i) {
    const page = pageEls[i];
    const cvs = overlays[i];
    if (!page || !cvs) return;
    const r = page.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    cvs.width = Math.round(r.width * DPR);
    cvs.height = Math.round(r.height * DPR);
  }

  function alignOverlays() {
    for (let i = 0; i < pageEls.length; i++) sizeOverlay(i);
    redrawAll();
  }

  // ---- canvas coords ----
  function toPagePos(e, i) {
    const page = pageEls[i];
    const r = page.getBoundingClientRect();
    if (!r.width || !r.height) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
    };
  }

  // ---- drawing one annotation onto an overlay (clearing handled by caller) ----
  function drawAnnotation(c, a) {
    if (!c) return;
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    const d = a.data || {};
    const col = d.color || '#ffeb3b';
    switch (a.type) {
      case 'highlight': {
        for (const r of d.rects || []) {
          ctx.fillStyle = col;
          ctx.globalAlpha = 0.35;
          ctx.fillRect(r.x * W, r.y * H, r.w * W, r.h * H);
          ctx.globalAlpha = 1;
        }
        break;
      }
      case 'underline': {
        for (const r of d.rects || []) {
          ctx.strokeStyle = col;
          ctx.lineWidth = Math.max(2, W * 0.006);
          ctx.beginPath();
          const y = (r.y + r.h) * H;
          ctx.moveTo(r.x * W, y);
          ctx.lineTo((r.x + r.w) * W, y);
          ctx.stroke();
        }
        break;
      }
      case 'freehand': {
        const pts = d.points || [];
        if (pts.length < 2) break;
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(2, W * 0.008);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0][0] * W, pts[0][1] * H);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * W, pts[i][1] * H);
        ctx.stroke();
        break;
      }
      case 'sticky': {
        // drawn as an HTML label (see renderSticky), nothing on canvas
        break;
      }
    }
  }

  function redrawPage(i) {
    const c = overlays[i];
    if (!c) return;
    const ctx = c.getContext('2d');
    const W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    // committed annotations
    for (const a of annotations) {
      if (a.page === i + 1 && a.type !== 'sticky') drawAnnotation(c, a);
    }
    // in-progress shape (same page)
    if (drawing && drawing.page === i + 1) {
      const saved = buildShapeData(drawing);
      drawShapeData(ctx, W, H, drawing.kind, saved, color);
    }
  }

  function redrawAll() {
    for (let i = 0; i < pageEls.length; i++) redrawPage(i);
    renderStickyAll();
  }

  // helper: draw transient shape from a data blob (does NOT clear — draws on top)
  function drawShapeData(ctx, W, H, kind, d, col) {
    switch (kind) {
      case 'highlight':
        for (const r of d.rects || []) { ctx.fillStyle = col; ctx.globalAlpha = 0.35; ctx.fillRect(r.x * W, r.y * H, r.w * W, r.h * H); ctx.globalAlpha = 1; }
        break;
      case 'underline':
        for (const r of d.rects || []) { ctx.strokeStyle = col; ctx.lineWidth = Math.max(2, W * 0.006); ctx.beginPath(); ctx.moveTo(r.x * W, (r.y + r.h) * H); ctx.lineTo((r.x + r.w) * W, (r.y + r.h) * H); ctx.stroke(); }
        break;
      case 'freehand': {
        const pts = d.points || [];
        if (pts.length < 2) break;
        ctx.strokeStyle = col; ctx.lineWidth = Math.max(2, W * 0.008); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.beginPath(); ctx.moveTo(pts[0][0] * W, pts[0][1] * H);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * W, pts[i][1] * H);
        ctx.stroke();
        break;
      }
    }
  }

  function shapeToData(dd) {
    const data = { color };
    if (dd.kind === 'freehand') data.points = dd.points;
    else {
      const x = Math.min(dd.x0, dd.x1), y = Math.min(dd.y0, dd.y1);
      data.rects = [{ x, y, w: Math.abs(dd.x1 - dd.x0), h: Math.abs(dd.y1 - dd.y0) }];
    }
    return data;
  }

  function buildShapeData(dd) {
    const data = {};
    if (dd.kind === 'freehand') data.points = dd.points;
    else {
      const x = Math.min(dd.x0, dd.x1), y = Math.min(dd.y0, dd.y1);
      data.rects = [{ x, y, w: Math.abs(dd.x1 - dd.x0), h: Math.abs(dd.y1 - dd.y0) }];
    }
    return data;
  }

  // ---- sticky labels (HTML, so they can show text + be clicked) ----
  function renderStickyAll() {
    for (let i = 0; i < pageEls.length; i++) {
      const holder = stickyEls[i];
      if (!holder) continue;
      holder.innerHTML = '';
      for (const a of annotations) {
        if (a.type !== 'sticky' || a.page !== i + 1) continue;
        const rect = (a.data && a.data.rects && a.data.rects[0]) || { x: 0.5, y: 0.5, w: 0.05, h: 0.03 };
        const pin = document.createElement('button');
        pin.className = 'an-sticky';
        pin.style.left = `${rect.x * 100}%`;
        pin.style.top = `${rect.y * 100}%`;
        pin.style.background = a.data.color || color;
        pin.textContent = '📌';
        pin.title = a.data.text || '';
        pin.addEventListener('click', (e) => {
          e.stopPropagation();
          editSticky(a);
        });
        holder.appendChild(pin);
      }
    }
  }

  function editSticky(a) {
    const val = window.prompt('Sticky note text:', a.data.text || '');
    if (val == null) return;
    a.data.text = val;
    renderStickyAll();
    markDirty();
  }

  // ---- persistence ----
  function markDirty() {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 500);
  }
  async function flush() {
    if (!dirty || bookId == null) return;
    dirty = false;
    try {
      await window.flipbook.annotations.save(bookId, annotations);
      window.showToast('Annotations saved');
    } catch (err) {
      window.showToast('Failed to save annotations');
      console.error(err);
    }
  }

  // ---- tool lifecycle ----
  function setMode(m) {
    mode = m;
    VW.classList.toggle('annotate', mode !== null);
    document.querySelectorAll('.an-tool').forEach((b) =>
      b.classList.toggle('act', b.dataset.an === mode));
    if (mode === null) alignOverlays();
  }

  function openAnnotate() {
    TOOL.hidden = false;
    setMode(null);
  }
  function closeAnnotate() {
    TOOL.hidden = true;
    setMode(null);
    flush();
  }

  TOOL.querySelectorAll('.an-tool').forEach((b) => {
    b.addEventListener('click', () => {
      const m = b.dataset.an;
      setMode(m === mode ? null : m);
      TOOL.querySelectorAll('.an-tool').forEach((x) => x.classList.toggle('is-active', x.dataset.an === mode));
      if (m === 'sticky' && m === mode) window.showToast('Click a page to place a note');
    });
  });
  COLOR.addEventListener('input', () => { color = COLOR.value; });
  COLOR.addEventListener('change', () => {
    // recolor committed annotations that used default? No — only new ones. Keep simple.
    redrawAll();
  });

  // ---- overlay + pointer plumbing ----
  function onPointerDown(e, i) {
    if (mode === null) return;
    if (mode === 'sticky') {
      const p = toPagePos(e, i);
      const id = 'an' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
      annotations.push({
        id,
        page: i + 1,
        type: 'sticky',
        data: { rects: [{ x: p.x, y: p.y, w: 0.05, h: 0.03 }], text: '', color }
      });
      renderStickyAll();
      const a = annotations[annotations.length - 1];
      setTimeout(() => editSticky(a), 0);
      markDirty();
      return;
    }
    const p = toPagePos(e, i);
    drawing = { page: i + 1, kind: mode, x0: p.x, y0: p.y, x1: p.x, y1: p.y, points: [[p.x, p.y]] };
    e.preventDefault();
  }
  function onPointerMove(e, i) {
    if (!drawing || drawing.page !== i + 1) return;
    const p = toPagePos(e, i);
    if (drawing.kind === 'freehand') drawing.points.push([p.x, p.y]);
    else { drawing.x1 = p.x; drawing.y1 = p.y; }
    redrawPage(i);
  }
  function onPointerUp(e, i) {
    if (!drawing || drawing.page !== i + 1) return;
    if (drawing.kind !== 'freehand') {
      const d = buildShapeData(drawing);
      if ((d.rects[0].w > 0.005 && d.rects[0].h > 0.003) || drawing.kind === 'sticky') {
        annotations.push({ id: genId(), page: i + 1, type: drawing.kind, data: shapeToData(drawing) });
      }
    } else {
      if (drawing.points.length >= 2) {
        annotations.push({ id: genId(), page: i + 1, type: 'freehand', data: { points: drawing.points.slice(), color } });
      }
    }
    const was = drawing.page;
    drawing = null;
    if (was === i + 1) redrawPage(i);
    markDirty();
  }
  function genId() {
    return 'an' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  }

  // ---- public API used by viewer.js ----
  window.Annotations = {
    open(id, els) {
      bookId = id;
      pageEls = els || [];
      overlays = [];
      stickyEls = [];
      annotations = [];
      pageEls.forEach((page, i) => {
        const c = document.createElement('canvas');
        c.className = 'an-overlay';
        page.appendChild(c);
        overlays.push(c);
        const h = document.createElement('div');
        h.className = 'an-sticky-layer';
        page.appendChild(h);
        stickyEls.push(h);
        c.addEventListener('pointerdown', (e) => onPointerDown(e, i));
        c.addEventListener('pointermove', (e) => onPointerMove(e, i));
        c.addEventListener('pointerup', (e) => onPointerUp(e, i));
        // prevent page-flip from also firing while drawing
        c.addEventListener('pointerdown', (e) => e.stopPropagation());
        c.addEventListener('click', (e) => e.stopPropagation());
      });
      alignOverlays();
      // Re-align once the flipbook has settled its first-frame layout.
      requestAnimationFrame(() => requestAnimationFrame(alignOverlays));
      window.flipbook.annotations.load(bookId).then((list) => {
        annotations = Array.isArray(list) ? list : [];
        redrawAll();
      }).catch(() => {});
    },
    align: alignOverlays,
    setMode(m) {
      setMode(m);
      TOOL.querySelectorAll('.an-tool').forEach((x) => x.classList.toggle('is-active', x.dataset.an === m));
    },
    exit() {
      closeAnnotate();
    },
    close() {
      flush();
      bookId = null;
      annotations = [];
      drawing = null;
      closeAnnotate();
      for (let i = 0; i < overlays.length; i++) {
        if (overlays[i] && overlays[i].parentNode) overlays[i].parentNode.removeChild(overlays[i]);
        if (stickyEls[i] && stickyEls[i].parentNode) stickyEls[i].parentNode.removeChild(stickyEls[i]);
      }
      overlays = []; stickyEls = []; pageEls = [];
    }
  };
})();