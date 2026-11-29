/* Batch 4 UI — Figures & Tables (feature 36).
   Owned file. Registers the `figures` panel with the Book Intelligence shell.
   All untrusted text (captions, OCR, table cells, book titles) is inserted with
   textContent or escaped with escapeHtml; no innerHTML is built from data.
   Nothing is invented: without image_path a neutral placeholder is shown, and
   missing table cells render as an em dash. */
(function () {
  'use strict';

  var KINDS = ['diagram', 'schematic', 'graph', 'chart', 'flowchart', 'circuit', 'map', 'plot', 'table', 'illustration', 'setup'];
  var TERMINAL = { done: 1, completed: 1, complete: 1, succeeded: 1, success: 1, failed: 1, error: 1, cancelled: 1, canceled: 1 };

  // ---------------------------------------------------------------- helpers

  function shell() { return window.BookIntel || {}; }

  function escapeHtml(value) {
    if (typeof shell().escapeHtml === 'function') return shell().escapeHtml(value);
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function el(tag, attrs, children) {
    if (typeof shell().el === 'function') return shell().el(tag, attrs, children);
    var node = document.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v == null || v === false) return;
      if (k === 'class') node.className = String(v);
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'html') node.innerHTML = String(v);
      else node.setAttribute(k, String(v));
    });
    (Array.isArray(children) ? children : children != null ? [children] : []).forEach(function (child) {
      if (child == null) return;
      node.appendChild(child && child.nodeType ? child : document.createTextNode(String(child)));
    });
    return node;
  }

  function formatPct(n) {
    if (typeof shell().formatPct === 'function') return shell().formatPct(n);
    var v = Math.max(0, Math.min(1, Number(n) || 0));
    return Math.round(v * 100) + '%';
  }

  function text(value, fallback) {
    if (value == null) return fallback || '';
    var s = String(value).trim();
    return s ? s : (fallback || '');
  }

  function api() {
    var fb = window.flipbook || {};
    return fb.bookIntel || shell().api || null;
  }

  function unwrap(res) {
    if (res && typeof res === 'object' && Object.prototype.hasOwnProperty.call(res, 'ok')) {
      if (!res.ok) throw new Error((res.error && res.error.message) || 'Book Intelligence request failed');
      return res.data;
    }
    return res;
  }

  async function call(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    var bridge = api();
    if (!bridge || typeof bridge[name] !== 'function') throw new Error(name + ' is unavailable in this build');
    return unwrap(await bridge[name].apply(bridge, args));
  }

  function listOf(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    var keys = ['figures', 'items', 'results', 'rows', 'data', 'list'];
    for (var i = 0; i < keys.length; i++) if (Array.isArray(data[keys[i]])) return data[keys[i]];
    return [];
  }

  function normalizeBooks(source) {
    var out = new Map();
    if (!source) return out;
    if (Array.isArray(source)) {
      source.forEach(function (b) {
        if (!b || typeof b !== 'object') return;
        var id = b.id != null ? b.id : b.bookId != null ? b.bookId : b.book_id;
        if (id == null) return;
        out.set(String(id), { id: id, title: text(b.title || b.name || b.filename || b.bookTitle, 'Book #' + id) });
      });
    } else if (typeof source === 'object') {
      Object.keys(source).forEach(function (k) {
        var b = source[k];
        var id = b && typeof b === 'object' ? (b.id != null ? b.id : k) : k;
        out.set(String(id), { id: id, title: b && typeof b === 'object' ? text(b.title || b.name, 'Book #' + id) : text(b, 'Book #' + id) });
      });
    }
    return out;
  }

  function bookIdOf(fig) {
    if (!fig || typeof fig !== 'object') return null;
    var v = fig.bookId != null ? fig.bookId : fig.book_id != null ? fig.book_id
      : fig.documentId != null ? fig.documentId : fig.document_id != null ? fig.document_id
      : (fig.book && typeof fig.book === 'object' ? fig.book.id : fig.book);
    return v == null || v === '' ? null : v;
  }

  function bookTitleOf(fig, books) {
    if (!fig || typeof fig !== 'object') return 'Unknown book';
    var own = text(fig.bookTitle || fig.book_title || (fig.book && typeof fig.book === 'object' ? fig.book.title : null));
    if (own) return own;
    var id = bookIdOf(fig);
    var found = id != null && books.get(String(id));
    return found ? found.title : (id != null ? 'Document #' + id : 'Unknown book');
  }

  function figId(fig) {
    if (!fig) return '';
    if (fig.id != null) return String(fig.id);
    return [bookIdOf(fig), fig.page, fig.kind, fig.caption].map(function (x) { return x == null ? '' : String(x); }).join(':');
  }

  function figKind(fig) { return text(fig && fig.kind, 'illustration').toLowerCase(); }
  function figPage(fig) { return fig && fig.page != null && fig.page !== '' ? String(fig.page) : null; }

  function captionOf(fig) { return text(fig && (fig.caption != null ? fig.caption : fig.title), ''); }

  function confidenceOf(fig) {
    var n = Number(fig && fig.confidence);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
  }

  function hasImage(fig) { return !!(fig && (fig.image_path || fig.imagePath)); }

  function imageSrc(raw) {
    var p = text(raw);
    if (!p) return null;
    if (/^(https?:|data:|file:)/i.test(p)) return p;
    if (p.charAt(0) === '/') return 'file://' + encodeURI(p);
    if (/^[A-Za-z]:[\\/]/.test(p)) return 'file:///' + encodeURI(p.replace(/\\/g, '/'));
    // A relative path cannot be resolved safely from the renderer. Showing a
    // guessed image would fabricate a visual, so treat it as unavailable.
    return null;
  }

  function parseTable(raw) {
    if (raw == null || raw === '') return null;
    var t = raw;
    if (typeof t === 'string') { try { t = JSON.parse(t); } catch (_) { return null; } }
    if (!t || typeof t !== 'object') return null;
    if (Array.isArray(t)) t = { rows: t };
    var rawHeaders = Array.isArray(t.headers) ? t.headers : Array.isArray(t.columns) ? t.columns
      : Array.isArray(t.fields) ? t.fields : null;
    var rawRows = Array.isArray(t.rows) ? t.rows : Array.isArray(t.data) ? t.data
      : Array.isArray(t.values) ? t.values : null;
    if (!rawHeaders && !rawRows) return null;
    var headers = (rawHeaders || []).map(function (h) { return cell(h, true); });
    var width = headers.length;
    var rows = (rawRows || []).map(function (row) {
      if (Array.isArray(row)) return row.map(function (c) { return cell(c); });
      if (row && typeof row === 'object' && Array.isArray(row.cells)) return row.cells.map(function (c) { return cell(c); });
      if (row && typeof row === 'object') {
        return (rawHeaders || []).map(function (h) {
          var key = h && typeof h === 'object' ? (h.key != null ? h.key : h.name != null ? h.name : h.label) : h;
          return cell(key != null ? row[key] : null);
        });
      }
      return [cell(row)];
    }).map(function (r) {
      if (!width) return r;
      var out = r.slice(0, width);
      while (out.length < width) out.push('—'); // padding is an explicit absence, not a fabricated value
      return out;
    });
    return { headers: headers, rows: rows };
  }

  function cell(value, header) {
    if (value == null || value === '') return header ? '' : '—';
    if (typeof value === 'object') {
      if (Array.isArray(value)) return value.map(function (v) { return cell(v); }).join(', ');
      return cell(value.text != null ? value.text : value.label != null ? value.label
        : value.value != null ? value.value : value.name, header);
    }
    return String(value);
  }

  function jobIdOf(job) {
    if (!job || typeof job !== 'object') return job ? String(job) : null;
    var v = job.jobId != null ? job.jobId : job.id != null ? job.id : job.job_id;
    return v == null || v === '' ? null : String(v);
  }

  function jobOf(data, id) {
    var rows = listOf(data);
    var found = rows.find(function (j) { return j && String(jobIdOf(j)) === String(id); });
    if (found) return found;
    if (data && typeof data === 'object' && String(jobIdOf(data)) === String(id)) return data;
    return null;
  }

  function isTerminal(status) { return !!TERMINAL[String(status || '').toLowerCase()]; }

  // ------------------------------------------------------------------ state

  var state = null;
  var counter = 0;

  function notify(message) {
    var ctx = state && state.ctx;
    if (ctx && typeof ctx.toast === 'function') { try { ctx.toast(message); } catch (_) {} }
  }

  function clearContent() {
    if (!state || !state.content) return;
    while (state.content.firstChild) state.content.removeChild(state.content.firstChild);
  }

  function showLoading() {
    clearContent();
    var box = el('div', { class: 'bi-figures-state', role: 'status', 'aria-live': 'polite' }, [
      el('span', { class: 'bi-figures-spinner', 'aria-hidden': 'true' }),
      el('span', { text: 'Loading figures and tables…' })
    ]);
    state.content.appendChild(box);
  }

  function showEmpty(message) {
    clearContent();
    state.content.appendChild(el('div', { class: 'bi-empty bi-figures-empty', role: 'status', text: message || 'No figures or tables have been extracted yet. Run extraction or clear your filters.' }));
  }

  function showError(err) {
    clearContent();
    var msg = err && err.message ? err.message : String(err || 'Unknown error');
    state.content.appendChild(el('div', { class: 'bi-error', role: 'alert' }, [
      el('strong', { text: 'Could not load figures. ' }),
      el('span', { text: msg })
    ]));
  }

  // ----------------------------------------------------------- load/filters

  function filtered(figures) {
    var kind = state.kind;
    var book = state.book;
    return figures.filter(function (fig) {
      if (kind !== 'all' && figKind(fig) !== kind) return false;
      if (book !== 'all' && String(bookIdOf(fig)) !== String(book)) return false;
      return true;
    });
  }

  function scheduleLoad(delay) {
    if (state.loadTimer) clearTimeout(state.loadTimer);
    state.loadTimer = setTimeout(function () { state.loadTimer = null; load(); }, delay == null ? 140 : delay);
  }

  async function load() {
    if (!state) return;
    var seq = ++state.seq;
    state.loading = true;
    state.error = null;
    if (!state.query) showLoading();
    try {
      var data = state.query
        ? await call('figuresSearch', state.query)
        : await call('figuresList', {});
      if (!state || seq !== state.seq) return;
      state.figures = listOf(data);
      state.error = null;
    } catch (err) {
      if (!state || seq !== state.seq) return;
      state.figures = [];
      state.error = err;
    } finally {
      if (state && seq === state.seq) state.loading = false;
    }
    if (!state || seq !== state.seq) return;
    renderContent();
    renderBookOptions();
  }

  // ------------------------------------------------------------ card pieces

  function sourceLabel(fig, books) {
    var page = figPage(fig);
    var where = page ? ', page ' + page : '';
    return bookTitleOf(fig, books || state.books) + where;
  }

  function accessibleDescription(fig, books) {
    var parts = [figKind(fig) + ' from ' + sourceLabel(fig, books)];
    var cap = captionOf(fig);
    parts.push(cap || 'No caption was extracted for this figure.');
    var ocr = text(fig && fig.ocr_text != null ? fig.ocr_text : fig && fig.ocrText);
    if (ocr) parts.push('Recognised text: ' + ocr);
    var nearby = text(fig && fig.nearby_text != null ? fig.nearby_text : fig && fig.nearbyText);
    if (nearby) parts.push('Nearby text: ' + nearby);
    return parts.join('. ');
  }

  function placeholder(fig, broken) {
    var node = el('div', {
      class: 'bi-figures-placeholder',
      role: 'img',
      'aria-label': 'No image available for ' + captionOrKind(fig)
    }, [
      el('span', { class: 'bi-figures-placeholder-icon', 'aria-hidden': 'true', text: '▧' }),
      el('span', { text: broken ? 'The extracted image is not available at this location.' : 'No image was extracted for this figure.' })
    ]);
    return node;
  }

  function captionOrKind(fig) { return captionOf(fig) || figKind(fig) + ' on page ' + (figPage(fig) || 'unknown'); }

  function media(fig) {
    var holder = el('div', { class: 'bi-figures-media' });
    var src = hasImage(fig) ? imageSrc(fig.image_path || fig.imagePath) : null;
    if (!src) { holder.appendChild(placeholder(fig, false)); return holder; }
    var descId = 'bi-figures-desc-' + (++counter);
    var img = el('img', {
      class: 'bi-figures-img', src: src, loading: 'lazy',
      alt: captionOrKind(fig), 'aria-describedby': descId
    });
    img.addEventListener('error', function () {
      while (holder.firstChild) holder.removeChild(holder.firstChild);
      holder.appendChild(placeholder(fig, true));
    });
    holder.appendChild(img);
    holder.appendChild(el('p', {
      id: descId, class: 'bi-figures-sr',
      html: escapeHtml(accessibleDescription(fig, state.books))
    }));
    return holder;
  }

  function badge(fig) {
    var conf = confidenceOf(fig);
    return el('div', { class: 'bi-figures-badges' }, [
      el('span', { class: 'bi-figures-badge', text: figKind(fig) }),
      conf < 0.5 ? el('span', {
        class: 'bi-figures-badge bi-figures-badge--uncertain',
        title: 'Low extraction confidence', text: 'uncertain'
      }) : null
    ]);
  }

  function figureCard(fig) {
    var id = figId(fig);
    var pos = state.selected.indexOf(id);
    var card = el('article', {
      class: 'bi-figures-card' + (pos >= 0 ? ' is-selected' : ''),
      'data-figure-id': id
    });
    card.appendChild(badge(fig));
    card.appendChild(media(fig));

    var cap = captionOf(fig);
    card.appendChild(el('p', {
      class: 'bi-figures-caption' + (cap ? '' : ' bi-figures-caption--none'),
      title: cap || undefined,
      text: cap || 'No caption was extracted for this figure.'
    }));
    card.appendChild(el('p', {
      class: 'bi-figures-sr',
      html: escapeHtml(accessibleDescription(fig, state.books))
    }));

    var meta = el('div', { class: 'bi-figures-meta' }, [
      el('span', { class: 'bi-figures-meta-item', text: bookTitleOf(fig, state.books) }),
      figPage(fig) ? el('span', { class: 'bi-figures-meta-item', text: 'p. ' + figPage(fig) }) : null,
      el('span', {
        class: 'bi-figures-meta-item bi-figures-conf',
        title: 'Extraction confidence: ' + formatPct(confidenceOf(fig)),
        text: formatPct(confidenceOf(fig))
      })
    ]);
    card.appendChild(meta);

    var actions = el('div', { class: 'bi-figures-actions' });
    var select = el('button', {
      type: 'button', class: 'bi-btn bi-figures-select',
      'aria-pressed': pos >= 0 ? 'true' : 'false',
      text: pos >= 0 ? (pos === 0 ? 'Selected A' : 'Selected B') : 'Select to compare'
    });
    select.addEventListener('click', function () { toggleSelect(id); });
    actions.appendChild(select);

    if (parseTable(fig && (fig.table_json != null ? fig.table_json : fig.tableJson))) {
      var view = el('button', { type: 'button', class: 'bi-btn', text: 'View table' });
      view.setAttribute('aria-label', 'View table details for ' + captionOrKind(fig));
      view.addEventListener('click', function () { openDetail(fig, view); });
      actions.appendChild(view);
    }

    var explainHost = el('div', {});
    var explain = el('button', { type: 'button', class: 'bi-btn gemini', text: '✦ Explain with Gemini' });
    explain.setAttribute('aria-label', 'Explain figure with Gemini for ' + captionOrKind(fig));
    function runExplainFig() {
      var bridge = api();
      var g = shell().gemini;
      if (!bridge || typeof bridge.geminiExplain !== 'function' || !g) {
        if (g) g.renderExplainBox(explainHost, { error: new Error('Gemini explain bridge is unavailable.') });
        return;
      }
      explain.disabled = true;
      g.renderExplainBox(explainHost, { loading: true });
      Promise.resolve(bridge.geminiExplain({
        type: 'figure',
        item: fig,
        text: cap || captionOrKind(fig),
        bookId: fig.bookId || fig.book_id,
        bookTitle: bookTitleOf(fig, state.books)
      })).then(function (r) {
        explain.disabled = false;
        g.renderExplainBox(explainHost, { data: g.unwrap(r) }, function () { explainHost.innerHTML = ''; });
      }).catch(function (err) {
        explain.disabled = false;
        g.renderExplainBox(explainHost, { error: err, retry: runExplainFig });
      });
    }
    explain.addEventListener('click', runExplainFig);
    actions.appendChild(explain);

    var open = el('button', { type: 'button', class: 'bi-btn', text: 'Open original page' });
    open.setAttribute('aria-label', 'Open original page for ' + captionOrKind(fig));
    open.addEventListener('click', function () { void openOriginal(fig); });
    actions.appendChild(open);
    card.appendChild(actions);
    card.appendChild(explainHost);
    return card;
  }

  function renderContent() {
    if (!state) return;
    clearContent();
    if (state.error) { showError(state.error); return; }
    if (!state.figures.length) {
      showEmpty(state.query ? 'No figures matched “' + state.query + '”. Try another search or clear the filters.'
        : 'No figures or tables have been extracted yet. Run extraction or clear your filters.');
      return;
    }
    var shown = filtered(state.figures);
    var summary = el('p', {
      class: 'bi-figures-summary bi-small bi-muted',
      role: 'status', 'aria-live': 'polite',
      text: 'Showing ' + shown.length + ' of ' + state.figures.length + ' visual' + (state.figures.length === 1 ? '' : 's')
    });
    state.content.appendChild(summary);
    if (!shown.length) {
      state.content.appendChild(el('div', {
        class: 'bi-empty bi-figures-empty', role: 'status',
        text: 'No visuals match the current kind and book filters.'
      }));
      return;
    }
    var grid = el('div', { class: 'bi-figures-grid' });
    shown.forEach(function (fig) { grid.appendChild(figureCard(fig)); });
    state.content.appendChild(grid);
  }

  // -------------------------------------------------------------- selection

  function toggleSelect(id) {
    var pos = state.selected.indexOf(id);
    if (pos >= 0) state.selected.splice(pos, 1);
    else {
      if (state.selected.length >= 2) state.selected.shift();
      state.selected.push(id);
    }
    renderSelection();
    renderContent();
    refocusToggle(id);
  }

  function refocusToggle(id) {
    if (!state || !state.content) return;
    var cards = state.content.querySelectorAll('.bi-figures-card');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-figure-id') === String(id)) {
        var btn = cards[i].querySelector('.bi-figures-select');
        if (btn) { try { btn.focus(); } catch (_) {} }
        return;
      }
    }
  }

  function renderSelection() {
    if (!state || !state.compareBtn) return;
    var n = state.selected.length;
    state.compareBtn.textContent = 'Compare selected (' + n + '/2)';
    state.compareBtn.disabled = n !== 2;
    state.compareBtn.setAttribute('aria-disabled', n !== 2 ? 'true' : 'false');
  }

  function findFigure(id) {
    return state.figures.find(function (fig) { return figId(fig) === id; }) || null;
  }

  async function compareSelected() {
    if (state.selected.length !== 2) return;
    var a = findFigure(state.selected[0]);
    var b = findFigure(state.selected[1]);
    if (!a || !b) { showError(new Error('One of the selected figures is no longer available.')); return; }
    state.compareBtn.disabled = true;
    try {
      var result = await call('figuresCompare', figId(a), figId(b));
      openCompare(result, a, b, state.compareBtn);
    } catch (err) {
      notify('Could not compare figures: ' + (err && err.message ? err.message : err));
    } finally {
      renderSelection();
    }
  }

  // ------------------------------------------------------------ dialog shell

  function closeDialog() {
    if (!state || !state.dialog) return;
    var returnTo = state.dialogReturn;
    var host = state.dialog.parentNode;
    if (host) host.removeChild(state.dialog);
    state.dialog = null;
    state.dialogReturn = null;
    document.removeEventListener('keydown', state.dialogKey, true);
    state.dialogKey = null;
    if (returnTo && typeof returnTo.focus === 'function') { try { returnTo.focus(); } catch (_) {} }
  }

  function openDialog(label, trigger) {
    closeDialog();
    var overlay = el('div', {
      class: 'bi-figures-overlay',
      onclick: function (e) { if (e.target === overlay) closeDialog(); }
    });
    var titleId = 'bi-figures-dialog-title-' + (++counter);
    var dialog = el('section', {
      class: 'bi-figures-dialog', role: 'dialog', 'aria-modal': 'true',
      'aria-labelledby': titleId
    });
    var head = el('div', { class: 'bi-figures-dialog-head' }, [
      el('h2', { id: titleId, class: 'bi-figures-dialog-title', text: label })
    ]);
    var close = el('button', {
      type: 'button', class: 'bi-btn bi-figures-close',
      'aria-label': 'Close ' + label
    }, [el('span', { 'aria-hidden': 'true', text: '✕' })]);
    close.addEventListener('click', closeDialog);
    head.appendChild(close);
    dialog.appendChild(head);
    var body = el('div', { class: 'bi-figures-dialog-body' });
    dialog.appendChild(body);
    overlay.appendChild(dialog);
    state.root.appendChild(overlay);
    state.dialog = overlay;
    state.dialogReturn = trigger || null;
    state.dialogKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); closeDialog(); } };
    document.addEventListener('keydown', state.dialogKey, true);
    try { close.focus(); } catch (_) {}
    return body;
  }

  function sourceBlock(fig, label, books) {
    var page = figPage(fig);
    var block = el('div', { class: 'bi-figures-source' }, [
      el('span', { class: 'bi-figures-source-label', text: label }),
      el('span', { class: 'bi-figures-source-text', text: captionOrKind(fig) + ' — ' + sourceLabel(fig, books) })
    ]);
    if (page) {
      var open = el('button', { type: 'button', class: 'bi-btn bi-figures-source-open', text: 'Open original page' });
      open.setAttribute('aria-label', 'Open original page for ' + label + ': ' + captionOrKind(fig));
      open.addEventListener('click', function () { void openOriginal(fig); });
      block.appendChild(open);
    } else {
      block.appendChild(el('span', {
        class: 'bi-figures-source-none bi-small bi-muted',
        text: 'No page reference was extracted.'
      }));
    }
    return block;
  }

  // ----------------------------------------------------------- table details

  function openDetail(fig, trigger) {
    var table = parseTable(fig && (fig.table_json != null ? fig.table_json : fig.tableJson));
    var body = openDialog('Table details', trigger);
    body.appendChild(el('p', {
      class: 'bi-figures-detail-caption',
      text: captionOf(fig) || 'Uncaptioned table'
    }));
    body.appendChild(sourceBlock(fig, 'Source', state.books));

    if (!table) {
      body.appendChild(el('p', {
        class: 'bi-figures-note bi-small bi-muted',
        text: 'No structured table data was extracted for this figure. Nothing has been inferred.'
      }));
      return;
    }
    if (!table.rows.length) {
      body.appendChild(el('p', { class: 'bi-figures-note', text: 'The extracted table has no rows.' }));
      return;
    }
    var wrap = el('div', { class: 'bi-figures-table-wrap' });
    var t = el('table', { class: 'bi-figures-table' });
    if (table.headers.length) {
      var thead = el('thead');
      var hrow = el('tr');
      table.headers.forEach(function (h) { hrow.appendChild(el('th', { scope: 'col', text: h })); });
      thead.appendChild(hrow);
      t.appendChild(thead);
    }
    var tbody = el('tbody');
    table.rows.forEach(function (row) {
      var tr = el('tr');
      row.forEach(function (value, i) {
        if (i === 0 && row.length > 1) tr.appendChild(el('th', { scope: 'row', text: value }));
        else tr.appendChild(el('td', { text: value }));
      });
      tbody.appendChild(tr);
    });
    t.appendChild(tbody);
    wrap.appendChild(t);
    body.appendChild(wrap);
    body.appendChild(el('p', {
      class: 'bi-figures-note bi-small bi-muted',
      text: 'An em dash (—) marks a missing cell. No values have been filled in.'
    }));
  }

  // ------------------------------------------------------------- comparison

  function lines(value) {
    if (value == null) return [];
    if (Array.isArray(value)) return value.reduce(function (acc, v) { return acc.concat(lines(v)); }, []);
    if (typeof value === 'object') {
      var out = [];
      Object.keys(value).forEach(function (k) {
        var v = value[k];
        if (v && typeof v === 'object') out = out.concat(lines(v));
        else if (v != null && v !== '') out.push(k.replace(/_/g, ' ') + ': ' + String(v));
      });
      return out;
    }
    var s = String(value).trim();
    return s ? [s] : [];
  }

  function addList(parent, title, value) {
    var items = lines(value);
    if (!items.length) return;
    parent.appendChild(el('h3', { class: 'bi-figures-compare-heading', text: title }));
    var ul = el('ul', { class: 'bi-figures-compare-list' });
    items.forEach(function (item) { ul.appendChild(el('li', { text: item })); });
    parent.appendChild(ul);
  }

  function openCompare(result, a, b, trigger) {
    var data = result && typeof result === 'object' && (result.comparison || result.result) ? (result.comparison || result.result) : result;
    data = data && typeof data === 'object' ? data : { summary: text(data) };
    var body = openDialog('Figure comparison', trigger);
    var summary = text(data.summary || data.overview || data.analysis || data.conclusion);
    if (summary) body.appendChild(el('p', { class: 'bi-figures-compare-summary', text: summary }));

    addList(body, 'What they share', data.similarities != null ? data.similarities : data.shared);
    addList(body, 'How they differ', data.differences != null ? data.differences : data.contrasts);
    addList(body, 'Observations', data.observations != null ? data.observations : data.notes);
    addList(body, 'Unique to figure A', data.uniqueA != null ? data.uniqueA : data.unique_a);
    addList(body, 'Unique to figure B', data.uniqueB != null ? data.uniqueB : data.unique_b);

    var seen = { summary: 1, overview: 1, analysis: 1, conclusion: 1, similarities: 1, shared: 1,
      differences: 1, contrasts: 1, observations: 1, notes: 1, uniqueA: 1, unique_a: 1, uniqueB: 1, unique_b: 1,
      a: 1, b: 1, figureA: 1, figureB: 1, sourceA: 1, sourceB: 1 };
    var extras = Object.keys(data).filter(function (k) { return !seen[k] && data[k] != null && typeof data[k] !== 'object'; });
    if (extras.length) {
      var dl = el('dl', { class: 'bi-figures-compare-facts' });
      extras.forEach(function (k) {
        dl.appendChild(el('dt', { text: k.replace(/_/g, ' ') }));
        dl.appendChild(el('dd', { text: String(data[k]) }));
      });
      body.appendChild(dl);
    }
    if (!summary && !body.querySelector('ul') && !extras.length) {
      body.appendChild(el('p', {
        class: 'bi-figures-note bi-small bi-muted',
        text: 'The comparison service returned no structured observations.'
      }));
    }

    var sources = el('div', { class: 'bi-figures-compare-sources' }, [
      el('h3', { class: 'bi-figures-compare-heading', text: 'Source references' }),
      sourceBlock(a, 'Figure A', state.books),
      sourceBlock(b, 'Figure B', state.books)
    ]);
    body.appendChild(sources);
  }

  // ------------------------------------------------------- open original page

  function openAtPage(bookId, page) {
    var ctx = state && state.ctx ? state.ctx : {};
    if (typeof ctx.openBook === 'function') {
      try { var r = ctx.openBook(bookId, { page: page }); if (r && typeof r.then === 'function') return r.then(function () { return true; }); return Promise.resolve(true); }
      catch (_) {}
    }
    var fb = window.flipbook || {};
    if (typeof fb.openAt === 'function') return Promise.resolve(fb.openAt({ bookId: bookId, page: page })).then(function () { return true; });
    var tm = window.TabManager;
    var opener = typeof fb.openBook === 'function' ? fb.openBook : (tm && typeof tm.openBook === 'function' ? function (id) { return tm.openBook(id); } : null);
    if (opener) {
      return Promise.resolve(opener(bookId)).then(function () {
        var reader = window.Reader || {};
        if (typeof reader.goToPage === 'function') reader.goToPage(page);
        else if (typeof reader.openPage === 'function') reader.openPage(page);
        return true;
      });
    }
    return Promise.resolve(false);
  }

  async function openOriginal(fig) {
    var id = bookIdOf(fig);
    var page = figPage(fig);
    if (id == null || !page) { notify('No book and page reference were extracted for this figure.'); return; }
    try {
      var opened = await openAtPage(id, Number(page) || page);
      if (!opened) notify('Could not open the original page: no reader navigation is available.');
    } catch (err) {
      notify('Could not open the original page: ' + (err && err.message ? err.message : err));
    }
  }

  // ------------------------------------------------------- extraction / jobs

  function renderProgress() {
    if (!state || !state.progress) return;
    var job = state.job;
    while (state.progress.firstChild) state.progress.removeChild(state.progress.firstChild);
    if (!job) return;
    var status = text(job.status, 'queued');
    var done = Number(job.progress);
    var total = Number(job.total);
    var ratio = Number.isFinite(done) && Number.isFinite(total) && total > 0 ? Math.max(0, Math.min(1, done / total))
      : Number.isFinite(done) && done >= 0 && done <= 1 ? done : 0;
    state.progress.appendChild(el('div', { class: 'bi-figures-progress', role: 'status', 'aria-live': 'polite' }, [
      el('div', { class: 'bi-row' }, [
        el('span', { class: 'bi-figures-job-status', text: status }),
        el('span', { class: 'bi-figures-job-msg bi-small bi-muted', text: text(job.message, '') })
      ]),
      el('div', { class: 'bi-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(ratio * 100)), 'aria-label': 'Figure extraction progress' }, [
        el('span', { style: { width: formatPct(ratio) } })
      ]),
      el('span', { class: 'bi-figures-job-pct bi-small bi-muted', text: formatPct(ratio) })
    ]));
  }

  function stopPolling() {
    if (state && state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }

  function applyJob(job) {
    if (!state || !job) return;
    state.job = job;
    renderProgress();
    if (isTerminal(job.status)) {
      stopPolling();
      state.jobId = null;
      scheduleLoad(180);
      if (/fail|error|cancel/i.test(String(job.status))) notify('Figure extraction ' + String(job.status) + '.');
    }
  }

  function startPolling(id) {
    stopPolling();
    state.pollTimer = setInterval(function () { void refreshJob(id); }, 900);
  }

  async function refreshJob(id) {
    try {
      var data = await call('jobsList', { id: id });
      var job = jobOf(data, id) || (listOf(data).length === 1 ? listOf(data)[0] : null);
      if (job) applyJob(job);
    } catch (_) { /* a transient poll failure must not break the panel */ }
  }

  function subscribe() {
    var bridge = api();
    if (!bridge || typeof bridge.onEvent !== 'function' || state.unsub) return;
    try {
      state.unsub = bridge.onEvent(function (event) {
        if (!state) return;
        var payload = event && typeof event === 'object' && (event.payload || event.data) ? (event.payload || event.data) : event;
        var name = String((event && (event.type || event.name || event.event)) || (payload && (payload.type || payload.name)) || '');
        var job = payload && typeof payload === 'object' ? (payload.job || payload) : null;
        if (job && state.jobId && String(jobIdOf(job)) === String(state.jobId)) applyJob(job);
        if (/changed|figure|scan|job/i.test(name)) scheduleLoad(180);
      }) || null;
    } catch (_) { state.unsub = null; }
  }

  async function extract() {
    if (!state || !state.extractBtn) return;
    var bookId = state.extractBook && state.extractBook.value ? state.extractBook.value
      : (state.ctx.currentBookId != null ? state.ctx.currentBookId : state.ctx.bookId);
    if (bookId == null || bookId === '') { notify('Choose a book to extract figures from.'); return; }
    var bridge = api();
    if (!bridge || (!bridge.figuresExtract && !bridge.scan)) { notify('Figure extraction is not available in this build.'); return; }
    state.extractBtn.disabled = true;
    try {
      var job = typeof bridge.figuresExtract === 'function'
        ? await call('figuresExtract', bookId)
        : await call('scan', bookId, { kinds: ['figure'], scope: 'figures' });
      var id = jobIdOf(job);
      state.job = job && typeof job === 'object' ? job : { status: 'queued', message: 'Extraction queued', progress: 0, total: 1 };
      if (!id && state.job.jobId == null) state.job.jobId = null;
      renderProgress();
      if (id) { state.jobId = id; startPolling(id); }
      else { await load(); }
    } catch (err) {
      state.job = null;
      renderProgress();
      notify('Could not start extraction: ' + (err && err.message ? err.message : err));
    } finally {
      state.extractBtn.disabled = false;
    }
  }

  // ------------------------------------------------------------- book select

  function renderBookOptions() {
    if (!state || !state.bookSelect) return;
    var books = state.books;
    state.figures.forEach(function (fig) {
      var id = bookIdOf(fig);
      if (id != null && !books.has(String(id))) books.set(String(id), { id: id, title: bookTitleOf(fig, books) });
    });
    var current = state.book;
    state.bookSelect.innerHTML = '';
    state.bookSelect.appendChild(el('option', { value: 'all', text: 'All books' }));
    Array.from(books.values()).sort(function (x, y) { return String(x.title).localeCompare(String(y.title)); })
      .forEach(function (b) { state.bookSelect.appendChild(el('option', { value: String(b.id), text: b.title })); });
    state.bookSelect.value = Array.from(books.keys()).some(function (k) { return k === String(current); }) ? String(current) : 'all';
    state.book = state.bookSelect.value;
  }

  // --------------------------------------------------------------- lifecycle

  function dispose() {
    if (!state) return;
    stopPolling();
    if (state.loadTimer) { clearTimeout(state.loadTimer); state.loadTimer = null; }
    if (state.searchTimer) { clearTimeout(state.searchTimer); state.searchTimer = null; }
    if (state.unsub) {
      try {
        if (typeof state.unsub === 'function') state.unsub();
        else if (typeof api().removeListener === 'function') api().removeListener(state.unsub);
      } catch (_) {}
      state.unsub = null;
    }
    if (state.dialog) closeDialog();
    state.activated = false;
  }

  function activate() {
    if (!state || state.activated) return;
    state.activated = true;
    subscribe();
  }

  function deactivate() { dispose(); }

  function render(container, ctx) {
    dispose();
    state = {
      ctx: ctx || {}, books: normalizeBooks(ctx && ctx.books), figures: [], selected: [],
      kind: 'all', book: 'all', query: '', seq: 0, loading: false, error: null,
      job: null, jobId: null, pollTimer: null, loadTimer: null, searchTimer: null,
      unsub: null, activated: false, dialog: null, dialogKey: null, dialogReturn: null
    };

    var root = el('div', { class: 'bi-figures', role: 'region', 'aria-label': 'Figures and tables' });
    root.appendChild(el('div', { class: 'bi-figures-head' }, [
      el('h2', { class: 'bi-figures-title', text: 'Figures & Tables' }),
      el('p', {
        class: 'bi-figures-lede bi-small bi-muted',
        text: 'Extracted visuals and tables with their captions, sources and confidence. Missing images are never reconstructed.'
      })
    ]));

    var toolbar = el('div', { class: 'bi-figures-toolbar', role: 'group', 'aria-label': 'Figure filters' });

    var searchWrap = el('div', { class: 'bi-figures-field bi-figures-field--search' }, [
      el('label', { class: 'bi-figures-label', text: 'Search subject or content' })
    ]);
    var search = el('input', {
      type: 'search', class: 'bi-input', placeholder: 'Search captions, OCR and nearby text',
      'aria-label': 'Search figures by subject or content'
    });
    search.addEventListener('input', function () {
      state.query = search.value.trim();
      if (state.searchTimer) clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(function () { state.searchTimer = null; load(); }, 240);
    });
    searchWrap.appendChild(search);
    toolbar.appendChild(searchWrap);

    var kindWrap = el('div', { class: 'bi-figures-field' }, [el('label', { class: 'bi-figures-label', text: 'Kind' })]);
    var kindSelect = el('select', { class: 'bi-select', 'aria-label': 'Filter by figure kind' });
    kindSelect.appendChild(el('option', { value: 'all', text: 'All kinds' }));
    KINDS.forEach(function (k) { kindSelect.appendChild(el('option', { value: k, text: k })); });
    kindSelect.addEventListener('change', function () { state.kind = kindSelect.value; renderContent(); });
    kindWrap.appendChild(kindSelect);
    toolbar.appendChild(kindWrap);

    var bookWrap = el('div', { class: 'bi-figures-field' }, [el('label', { class: 'bi-figures-label', text: 'Book' })]);
    var bookSelect = el('select', { class: 'bi-select', 'aria-label': 'Filter by book' });
    bookSelect.appendChild(el('option', { value: 'all', text: 'All books' }));
    bookSelect.addEventListener('change', function () { state.book = bookSelect.value; renderContent(); });
    bookWrap.appendChild(bookSelect);
    toolbar.appendChild(bookWrap);
    root.appendChild(toolbar);

    var extractBar = el('div', { class: 'bi-figures-extract-bar', role: 'group', 'aria-label': 'Extract figures' });
    var extractBook = el('select', { class: 'bi-select bi-figures-extract-book', 'aria-label': 'Book to extract figures from' });
    Array.from(state.books.entries()).forEach(function (entry) {
      extractBook.appendChild(el('option', { value: String(entry[0]), text: entry[1].title }));
    });
    var chosen = state.ctx.currentBookId != null ? state.ctx.currentBookId : state.ctx.bookId;
    if (chosen != null && Array.from(state.books.keys()).some(function (k) { return k === String(chosen); })) extractBook.value = String(chosen);
    var extractBtn = el('button', { type: 'button', class: 'bi-btn primary bi-figures-extract', text: 'Extract figures' });
    extractBtn.addEventListener('click', function () { void extract(); });
    extractBar.append(extractBook, extractBtn);
    root.appendChild(extractBar);

    var progress = el('div', { class: 'bi-figures-progress-slot' });
    root.appendChild(progress);

    var compareBar = el('div', { class: 'bi-figures-compare-bar' }, [
      el('span', { class: 'bi-small bi-muted', text: 'Select up to two visuals to compare them.' })
    ]);
    var compareBtn = el('button', { type: 'button', class: 'bi-btn bi-figures-compare', text: 'Compare selected (0/2)' });
    compareBtn.disabled = true;
    compareBtn.setAttribute('aria-disabled', 'true');
    compareBtn.addEventListener('click', function () { void compareSelected(); });
    var clearBtn = el('button', { type: 'button', class: 'bi-btn', text: 'Clear selection' });
    clearBtn.addEventListener('click', function () { state.selected = []; renderSelection(); renderContent(); });
    compareBar.append(compareBtn, clearBtn);
    root.appendChild(compareBar);

    var content = el('div', { class: 'bi-figures-content' });
    root.appendChild(content);
    container.appendChild(root);

    state.root = root;
    state.content = content;
    state.bookSelect = bookSelect;
    state.kindSelect = kindSelect;
    state.search = search;
    state.extractBook = extractBook;
    state.extractBtn = extractBtn;
    state.compareBtn = compareBtn;
    state.progress = progress;

    activate();
    void load();
  }

  window.BookIntel.registerPanel({
    id: 'figures',
    title: 'Figures & Tables',
    order: 6,
    icon: 'F',
    render: render,
    activate: activate,
    deactivate: deactivate
  });
})();
