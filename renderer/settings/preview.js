/* ============================================================================
   Flipbook Settings — Contextual Live Preview.

   Renders real-time interactive previews for:
   - Appearance (theme, accent, density, typography)
   - PDF Reader (paper background, serif font, zoom layout)
   - Page-Turn Animation (interactive mini 3D flip with live speed and shadows)
   - Handwriting & Fonts (stroke smoothing, ink colour, pen width)
   Appears only when useful; collapses away cleanly to preserve screen space.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.preview = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function createPreviewManager({ store, appearance } = {}) {
    let containerEl = null;
    let activeCategory = null;
    let isCollapsed = false;

    const PREVIEWABLE_CATEGORIES = new Set(['appearance', 'reader', 'page-turn', 'handwriting']);

    function shouldShow(categoryId) {
      return PREVIEWABLE_CATEGORIES.has(categoryId) && !isCollapsed;
    }

    function render(container, categoryId) {
      containerEl = container;
      activeCategory = categoryId;
      if (!container) return;

      if (!PREVIEWABLE_CATEGORIES.has(categoryId)) {
        container.hidden = true;
        container.innerHTML = '';
        return;
      }

      container.hidden = false;
      container.className = 'set-preview-pane';

      const wrap = document.createElement('div');
      wrap.className = 'set-preview-wrap';

      // Header with close/toggle
      const head = document.createElement('div');
      head.className = 'set-preview-head';

      const title = document.createElement('span');
      title.className = 'set-preview-title';
      title.textContent = getPreviewTitle(categoryId);

      const toggleBtn = document.createElement('button');
      toggleBtn.className = 'set-preview-toggle-btn';
      toggleBtn.title = 'Collapse preview';
      toggleBtn.innerHTML = '<span class="set-icon-svg" data-icon="xmark"></span>';
      toggleBtn.addEventListener('click', () => {
        isCollapsed = true;
        container.hidden = true;
      });

      head.appendChild(title);
      head.appendChild(toggleBtn);
      wrap.appendChild(head);

      // Body depending on category
      const body = document.createElement('div');
      body.className = 'set-preview-body';

      if (categoryId === 'appearance') {
        renderAppearancePreview(body);
      } else if (categoryId === 'reader') {
        renderReaderPreview(body);
      } else if (categoryId === 'page-turn') {
        renderPageTurnPreview(body);
      } else if (categoryId === 'handwriting') {
        renderHandwritingPreview(body);
      }

      wrap.appendChild(body);
      container.innerHTML = '';
      container.appendChild(wrap);
    }

    function getPreviewTitle(catId) {
      switch (catId) {
        case 'appearance': return 'Appearance Preview';
        case 'reader': return 'Reader Surface';
        case 'page-turn': return 'Page-Turn Engine';
        case 'handwriting': return 'Ink & Typography';
        default: return 'Preview';
      }
    }

    // ---------------------------------------------------------------- appearance
    function renderAppearancePreview(target) {
      const card = document.createElement('div');
      card.className = 'prev-card prev-card--appearance';

      const win = document.createElement('div');
      win.className = 'prev-macos-win';

      // Traffic lights
      const winHead = document.createElement('div');
      winHead.className = 'prev-macos-win__head';
      winHead.innerHTML = `
        <span class="prev-dot prev-dot--red"></span>
        <span class="prev-dot prev-dot--yellow"></span>
        <span class="prev-dot prev-dot--green"></span>
        <span class="prev-macos-win__title">Flipbook Library</span>
      `;

      const winContent = document.createElement('div');
      winContent.className = 'prev-macos-win__content';

      const sidebar = document.createElement('div');
      sidebar.className = 'prev-macos-win__sidebar';
      sidebar.innerHTML = `
        <div class="prev-win-item is-active"><span class="prev-win-icon">📖</span> All Books</div>
        <div class="prev-win-item"><span class="prev-win-icon">⭐</span> Favorites</div>
        <div class="prev-win-item"><span class="prev-win-icon">📚</span> Research</div>
      `;

      const main = document.createElement('div');
      main.className = 'prev-macos-win__main';
      main.innerHTML = `
        <div class="prev-book-grid">
          <div class="prev-book-card"><div class="prev-book-cover prev-book-cover--1"></div><div class="prev-book-label">Principia</div></div>
          <div class="prev-book-card"><div class="prev-book-cover prev-book-cover--2"></div><div class="prev-book-label">Tractatus</div></div>
        </div>
        <div class="prev-actions">
          <button class="prev-btn prev-btn--primary">Primary Action</button>
          <button class="prev-btn prev-btn--quiet">Cancel</button>
        </div>
      `;

      winContent.appendChild(sidebar);
      winContent.appendChild(main);
      win.appendChild(winHead);
      win.appendChild(winContent);
      card.appendChild(win);
      target.appendChild(card);
    }

    // ---------------------------------------------------------------- reader
    function renderReaderPreview(target) {
      const card = document.createElement('div');
      card.className = 'prev-card prev-card--reader';

      const paperType = store ? store.get('reader.paper') || 'light' : 'light';
      const zoomVal = store ? store.get('reader.defaultZoom') || 100 : 100;

      const page = document.createElement('div');
      page.className = `prev-paper-page prev-paper-page--${paperType}`;
      page.style.transform = `scale(${Math.max(0.85, Math.min(1.15, zoomVal / 100))})`;

      page.innerHTML = `
        <div class="prev-paper-num">42</div>
        <h4 class="prev-paper-title">Chapter IV: The Motion of Bodies</h4>
        <p class="prev-paper-p">
          Every body persists in its state of being at rest or of moving uniformly
          straight forward, except insofar as it is compelled to change its state by
          force impressed upon it.
        </p>
        <p class="prev-paper-p">
          The alteration of motion is ever proportional to the motive force impress'd;
          and is made in the direction of the right line in which that force is impress'd.
        </p>
      `;

      card.appendChild(page);
      target.appendChild(card);
    }

    // ---------------------------------------------------------------- page-turn
    function renderPageTurnPreview(target) {
      const card = document.createElement('div');
      card.className = 'prev-card prev-card--pageturn';

      const duration = store ? store.get('pageTurn.duration') || 400 : 400;
      const shadowOn = store ? store.get('pageTurn.shadow') !== false : true;
      const opacity = store ? store.get('pageTurn.shadowOpacity') || 0.7 : 0.7;

      const book = document.createElement('div');
      book.className = 'prev-turn-book';

      const leftPage = document.createElement('div');
      leftPage.className = 'prev-turn-page prev-turn-page--left';
      leftPage.innerHTML = '<div class="prev-turn-page__content"><span>Left Page</span><br><small>Click edge to turn</small></div>';

      const rightPage = document.createElement('div');
      rightPage.className = 'prev-turn-page prev-turn-page--right';
      rightPage.innerHTML = '<div class="prev-turn-page__content"><span>Right Page</span><br><small>Original 400ms engine</small></div>';

      const flippingPage = document.createElement('div');
      flippingPage.className = 'prev-turn-flipping';
      flippingPage.style.transitionDuration = `${duration}ms`;

      const shadow = document.createElement('div');
      shadow.className = 'prev-turn-shadow';
      shadow.style.display = shadowOn ? 'block' : 'none';
      shadow.style.opacity = String(opacity);
      flippingPage.appendChild(shadow);

      book.appendChild(leftPage);
      book.appendChild(rightPage);
      book.appendChild(flippingPage);

      const controls = document.createElement('div');
      controls.className = 'prev-turn-controls';

      const flipBtn = document.createElement('button');
      flipBtn.className = 'btn btn--sm btn--primary';
      flipBtn.textContent = 'Test Flip Animation';

      let isFlipped = false;
      function doFlip() {
        isFlipped = !isFlipped;
        flippingPage.classList.toggle('is-flipped', isFlipped);
      }

      flipBtn.addEventListener('click', doFlip);
      book.addEventListener('click', doFlip);

      const caption = document.createElement('div');
      caption.className = 'prev-turn-caption';
      caption.innerHTML = `Engine: <strong>${duration}ms</strong> · Shadow: <strong>${Math.round(opacity * 100)}%</strong>`;

      controls.appendChild(flipBtn);
      card.appendChild(book);
      card.appendChild(caption);
      card.appendChild(controls);
      target.appendChild(card);
    }

    // ---------------------------------------------------------------- handwriting
    function renderHandwritingPreview(target) {
      const card = document.createElement('div');
      card.className = 'prev-card prev-card--handwriting';

      const penColor = store ? store.get('handwriting.penColor') || '#0a84ff' : '#0a84ff';
      const penWidth = store ? store.get('handwriting.penWidth') || 2 : 2;
      const smooth = store ? store.get('handwriting.smoothing') || 3 : 3;

      const canvas = document.createElement('canvas');
      canvas.width = 240;
      canvas.height = 120;
      canvas.className = 'prev-ink-canvas';

      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 240, 120);

        // Draw sample smooth cursive strokes
        ctx.strokeStyle = penColor;
        ctx.lineWidth = Number(penWidth);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        ctx.beginPath();
        ctx.moveTo(30, 75);
        ctx.bezierCurveTo(60, 25, 90, 110, 120, 60);
        ctx.bezierCurveTo(150, 20, 180, 90, 210, 50);
        ctx.stroke();

        ctx.font = '11px sans-serif';
        ctx.fillStyle = '#888888';
        ctx.fillText(`Smoothing: ${smooth}x · Pen width: ${penWidth}px`, 30, 105);
      }

      const note = document.createElement('div');
      note.className = 'prev-ink-note';
      note.textContent = 'Live Stroke Smoothing & Ink Swatch';

      card.appendChild(canvas);
      card.appendChild(note);
      target.appendChild(card);
    }

    function refresh() {
      if (containerEl && activeCategory) {
        render(containerEl, activeCategory);
      }
    }

    if (store && typeof store.onChange === 'function') {
      store.onChange(() => {
        refresh();
      });
    }

    return {
      render,
      refresh,
      shouldShow,
      get isCollapsed() { return isCollapsed; },
      set isCollapsed(val) { isCollapsed = Boolean(val); }
    };
  }

  return {
    createPreviewManager
  };
});
