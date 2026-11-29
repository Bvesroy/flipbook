/* Batch 4 Book Intelligence — Citations panel (Feature 38).
   Classic UMD wrapper, zero DOM at load time. All data comes from the locked
   preload bridge window.flipbook.bookIntel (citationsList / citationsResolve /
   citationsNetwork / jobsList / onEvent). Nothing is trusted: every string is
   written with textContent or escaped before it reaches an attribute, and the
   VERIFIED badge is driven strictly by the backend `verified` field so an
   inferred match can never be presented as verified. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BookIntelCitations = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';

  var PANEL = {
    id: 'citations',
    title: 'Citations',
    order: 8,
    icon: 'R',
    render: render,
    activate: activate,
    deactivate: deactivate
  };

  var state = {
    active: false,
    host: null,
    ctx: null,
    books: [],
    bookId: null,
    view: 'list',
    list: [],
    network: null,
    networkError: null,
    jobs: [],
    allLists: {},
    loading: false,
    error: null,
    resolving: {},
    activeId: null,
    nodes: null,
    eventCb: null,
    eventUnsub: null,
    pollTimer: null,
    reloadTimer: null,
    registered: false
  };

  /* ---------------------------------------------------------------- helpers */

  function BI() {
    return (typeof window !== 'undefined' && window.BookIntel) || {};
  }

  function bridge() {
    return (typeof window !== 'undefined' && window.flipbook && window.flipbook.bookIntel) || null;
  }

  function esc(value) {
    var B = BI();
    if (typeof B.escapeHtml === 'function') return B.escapeHtml(value);
    var s = value == null ? '' : String(value);
    var map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return s.replace(/[&<>"']/g, function (ch) { return map[ch]; });
  }

  function txt(value) {
    return value == null ? '' : String(value);
  }

  function num(value) {
    if (value == null || value === '') return null;
    var n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function arr(value) {
    return Array.isArray(value) ? value : [];
  }

  function parseJson(value, fallback) {
    if (value == null || value === '') return fallback;
    if (typeof value === 'object') return value;
    try { return JSON.parse(value); } catch (_) { return fallback; }
  }

  function toList(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    var keys = ['items', 'citations', 'references', 'rows', 'results', 'books'];
    for (var i = 0; i < keys.length; i++) {
      if (Array.isArray(data[keys[i]])) return data[keys[i]];
    }
    return [];
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function append(node, children) {
    if (children == null) return;
    var list = Array.isArray(children) ? children : [children];
    list.forEach(function (child) {
      if (child == null || child === false) return;
      node.appendChild(typeof child === 'string' || typeof child === 'number'
        ? document.createTextNode(String(child)) : child);
    });
  }

  function el(tag, attrs, children) {
    var node = document.createElement(String(tag || 'div'));
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class' || k === 'className') node.className = String(v);
      else if (k === 'text') node.textContent = String(v);
      else if (k.indexOf('on') === 0 && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style' && v && typeof v === 'object') Object.keys(v).forEach(function (s) { node.style[s] = v[s]; });
      else node.setAttribute(k, String(v));
    });
    append(node, children);
    return node;
  }

  function svg(tag, attrs) {
    var node = document.createElementNS(SVG_NS, String(tag));
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v != null) node.setAttribute(k, String(v));
    });
    return node;
  }

  function svgTitle(parent, text) {
    var t = svg('title', {});
    t.textContent = String(text == null ? '' : text);
    parent.appendChild(t);
    return t;
  }

  function unwrap(result) {
    if (!result || typeof result !== 'object') {
      return { ok: false, error: 'No response from Book Intelligence.' };
    }
    if (typeof result.ok !== 'boolean') return { ok: true, data: result };
    if (result.ok) return { ok: true, data: result.data };
    var err = result.error || {};
    return { ok: false, error: err.message || err.code || 'Book Intelligence request failed.' };
  }

  function call(name, args) {
    var b = bridge();
    if (!b || typeof b[name] !== 'function') {
      return Promise.resolve({ ok: false, error: 'Book Intelligence "' + name + '" is unavailable in this session.' });
    }
    return Promise.resolve()
      .then(function () { return b[name].apply(b, Array.isArray(args) ? args : []); })
      .then(unwrap)
      .catch(function (e) { return { ok: false, error: (e && e.message) || 'Request failed.' }; });
  }

  function toast(message, kind) {
    var t = state.ctx && state.ctx.toast;
    if (typeof t === 'function') {
      try { t(String(message), kind || 'info'); return; } catch (_) { /* fall through */ }
    }
    try {
      if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
        window.showToast(String(message), kind || 'info');
      }
    } catch (_) { /* non-fatal */ }
  }

  function idOfBook(book) {
    if (book == null) return null;
    if (typeof book === 'number' || typeof book === 'string') return book;
    if (book.id != null) return book.id;
    if (book.bookId != null) return book.bookId;
    if (book.book_id != null) return book.book_id;
    return null;
  }

  function bookTitle(book) {
    if (book == null) return '';
    if (typeof book === 'string') return book;
    return txt(book.title || book.name || book.fileName || book.filename || book.path || ('Book ' + idOfBook(book)));
  }

  function authorsOf(citation) {
    var raw = citation && (citation.authors_json != null ? citation.authors_json : citation.authors);
    var parsed = parseJson(raw, []);
    var out = [];
    if (Array.isArray(parsed)) {
      parsed.forEach(function (a) {
        var s = a && typeof a === 'object' ? txt(a.name || a.fullName || a.label) : txt(a);
        if (s.trim()) out.push(s.trim());
      });
    } else if (typeof parsed === 'string') {
      parsed.split(/\s*[,;]\s*/).forEach(function (s) { if (s.trim()) out.push(s.trim()); });
    }
    return out;
  }

  function verifiedOf(citation) {
    var v = citation && citation.verified;
    return v === true || v === 1 || v === '1' || v === 'true' || v === 'verified';
  }

  function flagsOf(citation) {
    var c = citation || {};
    var flags = [];
    if (!txt(c.raw_text).trim()) flags.push('No raw reference text');
    if (!txt(c.target_title).trim()) flags.push('Title not parsed');
    if (!authorsOf(c).length) flags.push('Authors missing');
    var year = num(c.year);
    if (year == null || year < 1000 || year > 2200) flags.push('Year missing or invalid');
    if (!txt(c.doi).trim() && !txt(c.url).trim() && !txt(c.external_id).trim()) {
      flags.push('No DOI, URL or external ID');
    }
    var conf = num(c.match_confidence);
    if (conf != null && conf < 0.45) flags.push('Low match confidence');
    return flags;
  }

  function keyOf(citation) {
    var c = citation || {};
    var doi = txt(c.doi).trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '').replace(/\/$/, '');
    if (doi) return 'doi:' + doi;
    var ext = txt(c.external_id).trim().toLowerCase();
    if (ext) return 'ext:' + ext;
    var title = txt(c.target_title || c.title).trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return title ? 'title:' + title : '';
  }

  function inLibraryOf(item) {
    if (!item) return false;
    if (item.inLibrary === true || item.in_library === true) return true;
    var key = keyOf(item);
    var itemTitle = txt(item.target_title || item.title).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    var books = state.books || [];
    for (var i = 0; i < books.length; i++) {
      var b = books[i] || {};
      var bKey = keyOf({
        doi: b.doi || (b.metadata && b.metadata.doi),
        external_id: b.external_id || b.isbn,
        target_title: bookTitle(b)
      });
      if (key && bKey && key === bKey) return true;
      var bTitle = bookTitle(b).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (itemTitle && bTitle && itemTitle === bTitle) return true;
    }
    return false;
  }

  function safeUrl(value) {
    var s = txt(value).trim();
    if (!s) return '';
    try {
      var url = new URL(s);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    } catch (_) { /* not a safe absolute URL */ }
    return '';
  }

  function nodeId(node) {
    if (!node) return null;
    if (node.id != null) return node.id;
    if (node.citationId != null) return node.citationId;
    if (node.refId != null) return node.refId;
    return node.key != null ? node.key : null;
  }

  function edgeSource(edge) {
    if (!edge) return null;
    if (edge.source != null) return edge.source;
    if (edge.from != null) return edge.from;
    return edge.a != null ? edge.a : null;
  }

  function edgeTarget(edge) {
    if (!edge) return null;
    if (edge.target != null) return edge.target;
    if (edge.to != null) return edge.to;
    return edge.b != null ? edge.b : null;
  }

  function nodeLabel(node) {
    if (!node) return '';
    return txt(node.label || node.title || node.target_title || node.name || node.id || 'Reference');
  }

  function isCitationEdge(edge) {
    var kind = txt(edge && (edge.kind || edge.type || edge.relation)).toLowerCase();
    return kind === 'cites' || kind === 'cited-by' || kind === 'cited_by' ||
      kind === 'citation' || kind === 'cites_work';
  }

  /* ------------------------------------------------------------ data loading */

  function activeCitationJobs() {
    return state.jobs.filter(function (j) {
      return /citation/i.test(txt(j && j.type)) &&
        /queued|running|retrying|pending|processing/i.test(txt(j && j.status));
    });
  }

  function scheduleJobPoll() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    if (!state.active || !activeCitationJobs().length) return;
    state.pollTimer = setInterval(function () {
      if (!state.active) { clearInterval(state.pollTimer); state.pollTimer = null; return; }
      call('jobsList', []).then(function (r) {
        if (!r.ok) return;
        state.jobs = toList(r.data);
        renderProgress();
        if (!activeCitationJobs().length) {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
          loadAll();
        }
      });
    }, 2000);
  }

  function loadAll() {
    var b = bridge();
    if (!b || typeof b.citationsList !== 'function') {
      state.loading = false;
      state.error = 'Citations API is unavailable in this session.';
      state.list = [];
      state.network = null;
      state.jobs = [];
      renderAll();
      return Promise.resolve();
    }

    state.loading = true;
    state.error = null;
    renderAll();

    var ids = (state.books || []).map(idOfBook).filter(function (id) { return id != null; });
    var selected = state.bookId;
    var listP = selected != null
      ? call('citationsList', [selected])
      : Promise.resolve({ ok: true, data: [] });
    var netP = (ids.length && typeof b.citationsNetwork === 'function')
      ? call('citationsNetwork', [ids])
      : Promise.resolve({ ok: false, error: 'Network data unavailable' });
    var otherIds = ids.filter(function (id) { return String(id) !== String(selected); }).slice(0, 100);
    var otherP = Promise.all(otherIds.map(function (id) {
      return call('citationsList', [id]).then(function (r) {
        return { id: id, items: r.ok ? toList(r.data) : [] };
      });
    }));
    var jobsP = typeof b.jobsList === 'function'
      ? call('jobsList', [])
      : Promise.resolve({ ok: false, error: 'Jobs unavailable' });

    return Promise.all([listP, netP, otherP, jobsP]).then(function (res) {
      var lr = res[0], nr = res[1], others = res[2], jr = res[3];
      if (lr.ok) { state.list = toList(lr.data); state.error = null; }
      else { state.list = []; state.error = lr.error; }
      state.network = nr.ok && nr.data && typeof nr.data === 'object' ? nr.data : null;
      state.networkError = nr.ok ? null : nr.error;
      state.allLists = {};
      others.forEach(function (o) { state.allLists[String(o.id)] = o.items; });
      if (selected != null) state.allLists[String(selected)] = state.list.slice();
      state.jobs = jr.ok ? toList(jr.data) : [];
      state.loading = false;
      renderAll();
      scheduleJobPoll();
    }).catch(function (e) {
      state.loading = false;
      state.error = (e && e.message) || 'Unable to load citations.';
      renderAll();
    });
  }

  /* -------------------------------------------------------------- rendering */

  function buildSkeleton() {
    var host = state.host;
    clear(host);
    host.classList.add('bi-citations');

    var select = el('select', {
      class: 'bi-select bi-citations-select',
      'aria-label': 'Choose a book',
      onChange: onBookChange
    });
    var extract = el('button', {
      class: 'bi-btn bi-citations-extract', type: 'button', onClick: onExtract, text: 'Extract references'
    });
    var viewSwitch = el('div', { class: 'bi-citations-viewswitch', role: 'group', 'aria-label': 'Citations view' }, [
      el('button', { class: 'bi-btn', type: 'button', 'data-view': 'list', onClick: onViewClick, text: 'References' }),
      el('button', { class: 'bi-btn', type: 'button', 'data-view': 'network', onClick: onViewClick, text: 'Network' })
    ]);
    var head = el('div', { class: 'bi-citations-head' }, [
      el('div', {}, [
        el('h2', { class: 'bi-section-title', text: 'Citations & references' }),
        el('p', { class: 'bi-small bi-muted', text: 'Extract, verify and explore the works cited across your library.' })
      ]),
      el('div', { class: 'bi-citations-toolbar', role: 'group', 'aria-label': 'Citation controls' }, [
        el('label', { class: 'bi-citations-field' }, [
          el('span', { class: 'bi-citations-label', text: 'Book' }), select
        ]),
        extract,
        viewSwitch
      ])
    ]);
    host.appendChild(head);

    state.nodes = {
      select: select,
      extract: extract,
      alert: el('div', { class: 'bi-citations-alert', role: 'alert' }),
      progress: el('div', { class: 'bi-citations-progress' }),
      body: el('div', { class: 'bi-citations-body' }),
      insights: el('div', { class: 'bi-citations-insights' })
    };
    host.appendChild(state.nodes.alert);
    host.appendChild(state.nodes.progress);
    host.appendChild(state.nodes.body);
    host.appendChild(state.nodes.insights);
  }

  function renderControls() {
    var n = state.nodes;
    if (!n) return;
    clear(n.select);
    if (!state.books.length) {
      n.select.appendChild(el('option', { value: '', text: 'No books available' }));
    }
    state.books.forEach(function (b) {
      n.select.appendChild(el('option', {
        value: String(idOfBook(b)),
        text: bookTitle(b)
      }));
    });
    if (state.books.length) n.select.value = String(state.bookId);
    n.extract.disabled = state.loading || state.bookId == null;
    n.extract.textContent = state.loading ? 'Working…' : 'Extract references';

    var switches = state.host ? state.host.querySelectorAll('[data-view]') : [];
    Array.prototype.forEach.call(switches, function (btn) {
      var on = btn.getAttribute('data-view') === state.view;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function renderAlert() {
    var n = state.nodes;
    if (!n) return;
    clear(n.alert);
    if (!state.error) { n.alert.setAttribute('hidden', ''); return; }
    n.alert.removeAttribute('hidden');
    n.alert.appendChild(el('span', { text: state.error }));
  }

  function renderProgress() {
    var n = state.nodes;
    if (!n) return;
    clear(n.progress);
    var jobs = activeCitationJobs();
    if (!jobs.length) { n.progress.setAttribute('hidden', ''); return; }
    n.progress.removeAttribute('hidden');
    jobs.slice(0, 5).forEach(function (job) {
      var wrap = el('div', { class: 'bi-citations-job' });
      wrap.appendChild(el('div', { class: 'bi-citations-jobline' }, [
        el('span', { text: txt(job.message || job.type || 'Citation job') }),
        el('span', { class: 'bi-small bi-muted', text: txt(job.status) })
      ]));
      var done = num(job.progress), total = num(job.total);
      var bar = el('div', { class: 'bi-bar bi-citations-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' });
      if (done != null && total != null && total > 0) {
        var pct = Math.max(0, Math.min(100, Math.round((done / total) * 100)));
        bar.setAttribute('aria-valuenow', String(pct));
        bar.appendChild(el('span', { style: { width: pct + '%' } }));
      } else {
        // Honest indeterminate state: never fabricate a percentage.
        bar.classList.add('is-indeterminate');
        bar.setAttribute('aria-label', 'Progress unavailable');
        bar.appendChild(el('span', { style: { width: '100%' } }));
      }
      wrap.appendChild(bar);
      n.progress.appendChild(wrap);
    });
  }

  function renderBody() {
    var n = state.nodes;
    if (!n) return;
    clear(n.body);
    if (state.loading) {
      n.body.appendChild(el('div', { class: 'bi-citations-loading', role: 'status', 'aria-live': 'polite' }, [
        el('span', { class: 'bi-citations-spinner', 'aria-hidden': 'true' }),
        el('span', { text: 'Loading references…' })
      ]));
      return;
    }
    if (state.view === 'network') renderNetwork(n.body);
    else renderList(n.body);
  }

  function renderList(host) {
    if (!state.list.length) {
      host.appendChild(el('div', {
        class: 'bi-empty',
        text: 'No references extracted for this book yet. Use “Extract references” to start a background scan.'
      }));
      return;
    }
    var verified = state.list.filter(verifiedOf).length;
    var flagged = state.list.filter(function (c) { return flagsOf(c).length > 0; }).length;
    host.appendChild(el('div', {
      class: 'bi-citations-summary bi-small bi-muted',
      text: state.list.length + ' references · ' + verified + ' verified · ' + flagged + ' flagged as incomplete'
    }));
    var ul = el('ul', { class: 'bi-list bi-citations-list' });
    state.list.forEach(function (c) { ul.appendChild(citationCard(c)); });
    host.appendChild(ul);
  }

  function citationCard(citation) {
    var verified = verifiedOf(citation);
    var flags = flagsOf(citation);
    var inLib = inLibraryOf(citation);
    var item = el('li', {
      class: 'bi-citations-item' + (String(state.activeId) != null && String(state.activeId) === String(citation.id) ? ' is-active' : ''),
      'data-cid': String(citation.id)
    });

    var badges = el('div', { class: 'bi-citations-itemtop' }, [
      el('span', {
        class: 'bi-citations-badge ' + (verified ? 'is-verified' : 'is-inferred'),
        text: verified ? 'VERIFIED' : 'INFERRED'
      }),
      inLib ? el('span', { class: 'bi-citations-badge is-library', text: 'IN MY LIBRARY' }) : null,
      flags.length ? el('span', { class: 'bi-citations-badge is-flagged', text: 'INCOMPLETE' }) : null,
      el('span', { class: 'bi-small bi-muted', text: txt(citation.target_type || 'reference') })
    ]);
    item.appendChild(badges);

    item.appendChild(el('div', {
      class: 'bi-citations-title',
      text: txt(citation.target_title) || 'Untitled reference'
    }));

    var authors = authorsOf(citation);
    var year = num(citation.year);
    var meta = [authors.join(', '), year != null ? String(year) : '', txt(citation.venue)].filter(Boolean);
    if (meta.length) item.appendChild(el('div', { class: 'bi-small bi-muted', text: meta.join(' · ') }));

    var raw = txt(citation.raw_text);
    if (raw) item.appendChild(el('blockquote', {
      class: 'bi-citations-raw', title: esc(raw.slice(0, 300)), text: raw
    }));

    var ids = el('div', { class: 'bi-citations-ids' });
    var doi = txt(citation.doi).trim();
    if (doi) {
      ids.appendChild(el('a', {
        class: 'bi-mono bi-citations-link',
        href: safeUrl('https://doi.org/' + encodeURIComponent(doi)),
        target: '_blank', rel: 'noopener noreferrer',
        text: 'DOI ' + doi
      }));
    }
    var url = safeUrl(citation.url);
    if (url) {
      ids.appendChild(el('a', {
        class: 'bi-citations-link', href: url, target: '_blank',
        rel: 'noopener noreferrer', text: 'Source URL'
      }));
    }
    if (txt(citation.external_id)) {
      ids.appendChild(el('span', { class: 'bi-small bi-muted', text: 'ID ' + txt(citation.external_id) }));
    }
    var conf = num(citation.match_confidence);
    if (conf != null) {
      ids.appendChild(el('span', { class: 'bi-small bi-muted', text: 'Match ' + Math.round(conf * 100) + '%' }));
    }
    item.appendChild(ids);

    if (flags.length) {
      item.appendChild(el('div', { class: 'bi-citations-flags', text: 'Flagged: ' + flags.join('; ') }));
    }

    var resolving = !!state.resolving[String(citation.id)];
    var btn = el('button', {
      class: 'bi-btn bi-citations-resolve', type: 'button',
      text: resolving ? 'Resolving…' : 'Resolve metadata'
    });
    btn.disabled = resolving || citation.id == null;
    btn.addEventListener('click', function () { onResolve(citation); });

    var explainHost = el('div', {});
    var explainBtn = el('button', {
      class: 'bi-btn gemini', type: 'button', text: '✦ Explain with Gemini'
    });
    function runExplainCit() {
      var bridge = api();
      if (!bridge || typeof bridge.geminiExplain !== 'function' || !B.gemini) {
        if (B.gemini) B.gemini.renderExplainBox(explainHost, { error: new Error('Gemini explain bridge is unavailable.') });
        return;
      }
      explainBtn.disabled = true;
      B.gemini.renderExplainBox(explainHost, { loading: true });
      Promise.resolve(bridge.geminiExplain({
        type: 'citation',
        item: citation,
        text: raw || txt(citation.target_title),
        bookId: citation.bookId || citation.book_id
      })).then(function (r) {
        explainBtn.disabled = false;
        B.gemini.renderExplainBox(explainHost, { data: B.gemini.unwrap(r) }, function () { explainHost.innerHTML = ''; });
      }).catch(function (err) {
        explainBtn.disabled = false;
        B.gemini.renderExplainBox(explainHost, { error: err, retry: runExplainCit });
      });
    }
    explainBtn.addEventListener('click', runExplainCit);
    item.appendChild(el('div', { class: 'bi-row' }, [btn, explainBtn]));
    item.appendChild(explainHost);
    return item;
  }

  function positions(nodes) {
    var out = new Map();
    var n = Math.max(1, nodes.length);
    nodes.forEach(function (node, i) {
      var id = String(nodeId(node));
      if (out.has(id)) return;
      var angle = (i / n) * Math.PI * 2;
      var year = num(node.year);
      var radius = year != null ? 130 + (Math.abs(year) % 10) * 20 : 180;
      out.set(id, {
        x: 450 + Math.cos(angle) * radius,
        y: 260 + Math.sin(angle) * radius * 0.62
      });
    });
    return out;
  }

  function renderNetwork(host) {
    var net = state.network;
    var nodes = net && Array.isArray(net.nodes) ? net.nodes : [];
    var edges = net && Array.isArray(net.edges) ? net.edges : [];
    host.appendChild(el('div', {
      class: 'bi-citations-netbar bi-small bi-muted',
      text: nodes.length ? nodes.length + ' nodes · ' + edges.length + ' edges' : 'No network data'
    }));

    if (!nodes.length) {
      var message = state.networkError
        ? 'Network unavailable: ' + state.networkError
        : 'No citation network is available for this library yet. Extract references first.';
      host.appendChild(el('div', { class: 'bi-empty', text: message }));
      return;
    }

    var pos = positions(nodes);
    var canvas = svg('svg', {
      viewBox: '0 0 900 520', class: 'bi-citations-svg', role: 'img',
      'aria-label': 'Citation network with ' + nodes.length + ' references'
    });

    edges.forEach(function (edge) {
      var a = pos.get(String(edgeSource(edge)));
      var b = pos.get(String(edgeTarget(edge)));
      if (!a || !b) return;
      var citationEdge = isCitationEdge(edge);
      var line = svg('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        class: 'bi-citations-edge ' + (citationEdge ? 'is-citation' : 'is-similarity')
      });
      svgTitle(line, (edge.kind || edge.type || 'relation') + ': ' +
        nodeLabel({ id: edgeSource(edge) }) + ' → ' + nodeLabel({ id: edgeTarget(edge) }));
      canvas.appendChild(line);
    });

    nodes.forEach(function (node) {
      var p = pos.get(String(nodeId(node)));
      var label = nodeLabel(node);
      var g = svg('g', {
        tabindex: '0', role: 'button',
        class: 'bi-citations-node' + (inLibraryOf(node) ? ' is-inlibrary' : ''),
        'aria-label': label + (node.year ? ', ' + node.year : '')
      });
      if (inLibraryOf(node)) {
        g.appendChild(svg('circle', { cx: p.x, cy: p.y, r: 16, class: 'bi-citations-nodering' }));
      }
      g.appendChild(svg('circle', { cx: p.x, cy: p.y, r: 11, class: 'bi-citations-nodecircle' }));
      svgTitle(g, label);
      var text = svg('text', { x: p.x + 15, y: p.y + 4, class: 'bi-citations-nodelabel' });
      text.textContent = label.slice(0, 30);
      g.appendChild(text);
      g.addEventListener('click', function () { openReference(node); });
      g.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openReference(node);
        }
      });
      canvas.appendChild(g);
    });

    var wrap = el('div', { class: 'bi-citations-netwrap' });
    wrap.appendChild(canvas);
    host.appendChild(wrap);
    host.appendChild(el('div', { class: 'bi-citations-legend' }, [
      el('span', { class: 'bi-citations-legenditem is-cite', text: 'Cites / cited-by (verified)' }),
      el('span', { class: 'bi-citations-legenditem is-sim', text: 'Similarity (local / inferred)' })
    ]));
    if (net.incomplete) {
      host.appendChild(el('div', {
        class: 'bi-citations-flags',
        text: 'Partial graph: one or more citation sources were unavailable.'
      }));
    }
  }

  function normalizeInsight(value) {
    if (value == null) return null;
    if (typeof value === 'string') return { title: value, detail: '', count: 0 };
    var title = txt(value.title || value.label || value.target_title || value.name || value.id);
    var detail = txt(value.detail || value.reason || value.note || value.source);
    var count = num(value.count);
    if (!detail) {
      var books = num(value.bookCount);
      if (books == null && Array.isArray(value.books)) books = value.books.length;
      if (books != null) detail = books + ' books';
      else {
        var score = num(value.influence);
        if (score == null) score = num(value.score);
        if (score == null) score = num(value.inDegree);
        if (score != null) detail = 'Influence score ' + score;
      }
    }
    if (!title) return null;
    return { title: title, detail: detail, count: count == null ? 0 : count };
  }

  function descCount(a, b) {
    return (b.count || 0) - (a.count || 0) || txt(a.title).localeCompare(txt(b.title));
  }

  function computeShared() {
    var net = state.network;
    if (net && Array.isArray(net.shared) && net.shared.length) {
      return net.shared.map(normalizeInsight).filter(Boolean).sort(descCount).slice(0, 8);
    }
    if (net && Array.isArray(net.nodes)) {
      var fromNodes = [];
      net.nodes.forEach(function (node) {
        var count = num(node.bookCount);
        if (count == null && Array.isArray(node.citingBooks)) count = node.citingBooks.length;
        if (count == null && Array.isArray(node.bookIds)) count = node.bookIds.length;
        if (count == null && Array.isArray(node.sharedBy)) count = node.sharedBy.length;
        if (count != null && count > 1) {
          fromNodes.push({ title: nodeLabel(node), detail: count + ' books', count: count });
        }
      });
      if (fromNodes.length) return fromNodes.sort(descCount).slice(0, 8);
    }
    // Honest local derivation: count distinct loaded books per DOI/title.
    var map = new Map();
    Object.keys(state.allLists || {}).forEach(function (bookId) {
      (state.allLists[bookId] || []).forEach(function (citation) {
        var key = keyOf(citation);
        if (!key) return;
        var rec = map.get(key) || {
          title: txt(citation.target_title) || txt(citation.raw_text).slice(0, 80) || key,
          books: new Set()
        };
        rec.books.add(String(bookId));
        map.set(key, rec);
      });
    });
    var out = [];
    map.forEach(function (rec) {
      if (rec.books.size > 1) {
        out.push({ title: rec.title, detail: rec.books.size + ' books', count: rec.books.size });
      }
    });
    return out.sort(descCount).slice(0, 8);
  }

  function computeInfluential() {
    var net = state.network;
    if (net && Array.isArray(net.influential) && net.influential.length) {
      return net.influential.map(normalizeInsight).filter(Boolean).sort(descCount).slice(0, 8);
    }
    if (net && Array.isArray(net.nodes)) {
      var fromNodes = [];
      net.nodes.forEach(function (node) {
        var score = num(node.influence);
        if (score == null) score = num(node.inDegree);
        if (score == null) score = num(node.citedByCount);
        if (score == null) score = num(node.score);
        if (score != null && score > 0) {
          fromNodes.push({ title: nodeLabel(node), detail: 'Influence score ' + score, count: score });
        }
      });
      if (fromNodes.length) return fromNodes.sort(descCount).slice(0, 8);
    }
    var edges = net && Array.isArray(net.edges) ? net.edges : [];
    var degree = new Map();
    edges.forEach(function (edge) {
      if (!isCitationEdge(edge)) return;
      var target = String(edgeTarget(edge));
      if (!target || target === 'null' || target === 'undefined') return;
      degree.set(target, (degree.get(target) || 0) + 1);
    });
    if (!degree.size) return [];
    var labels = new Map();
    ((net && net.nodes) || []).forEach(function (node) {
      labels.set(String(nodeId(node)), nodeLabel(node));
    });
    var out = [];
    degree.forEach(function (count, id) {
      out.push({
        title: labels.get(id) || id,
        detail: count + ' incoming citation' + (count === 1 ? '' : 's'),
        count: count
      });
    });
    return out.sort(descCount).slice(0, 8);
  }

  function insightSection(title, items, emptyMessage) {
    var section = el('section', { class: 'bi-card bi-citations-insight' });
    section.appendChild(el('h3', { class: 'bi-section-title', text: title }));
    if (!items.length) {
      section.appendChild(el('div', { class: 'bi-small bi-muted', text: emptyMessage }));
      return section;
    }
    var ul = el('ul', { class: 'bi-list' });
    items.forEach(function (item) {
      ul.appendChild(el('li', {}, [
        el('div', { class: 'bi-citations-insighttitle', text: item.title }),
        item.detail ? el('div', { class: 'bi-small bi-muted', text: item.detail }) : null
      ]));
    });
    section.appendChild(ul);
    return section;
  }

  function renderInsights() {
    var n = state.nodes;
    if (!n) return;
    clear(n.insights);
    var grid = el('div', { class: 'bi-citations-insightgrid' }, [
      insightSection(
        'Papers cited by multiple books',
        computeShared(),
        'No paper in the loaded library is cited by more than one book.'
      ),
      insightSection(
        'Influential references',
        computeInfluential(),
        'No influential references were reported for the loaded library.'
      )
    ]);
    n.insights.appendChild(grid);
  }

  function renderAll() {
    if (!state.host) return;
    renderControls();
    renderAlert();
    renderProgress();
    renderBody();
    renderInsights();
  }

  /* ---------------------------------------------------------------- actions */

  function onBookChange(event) {
    var value = event && event.target && event.target.value;
    if (value == null || value === '') return;
    var book = state.books.filter(function (b) { return String(idOfBook(b)) === String(value); })[0];
    var id = book ? idOfBook(book) : value;
    if (String(id) === String(state.bookId)) return;
    state.bookId = id;
    state.activeId = null;
    state.list = [];
    state.allLists = {};
    loadAll();
  }

  function onViewClick(event) {
    var view = event && event.currentTarget && event.currentTarget.getAttribute('data-view');
    if (view !== 'list' && view !== 'network') return;
    state.view = view;
    renderControls();
    renderBody();
  }

  function openReference(node) {
    var id = nodeId(node);
    var found = null;
    var i;
    for (i = 0; i < state.list.length; i++) {
      if (String(state.list[i].id) === String(id)) { found = state.list[i]; break; }
    }
    if (!found) {
      var alternate = node && (node.citationId || node.refId);
      for (i = 0; i < state.list.length; i++) {
        if (String(state.list[i].id) === String(alternate)) { found = state.list[i]; break; }
      }
    }
    if (!found) {
      // Only node-reported data; the same verified/inferred discipline applies.
      found = {
        id: id,
        raw_text: txt(node.rawText || node.raw_text),
        target_title: nodeLabel(node),
        authors_json: node.authors_json || node.authors || [],
        year: node.year,
        doi: node.doi,
        url: node.url,
        venue: node.venue,
        external_id: node.external_id || node.externalId,
        target_type: node.target_type || node.type || 'reference',
        verified: node.verified,
        match_confidence: node.match_confidence != null ? node.match_confidence : node.confidence
      };
      toast('Showing reference details reported by this network node.', 'info');
    }
    state.activeId = found.id;
    state.view = 'list';
    renderControls();
    renderBody();
    var items = state.host ? state.host.querySelectorAll('.bi-citations-item') : [];
    Array.prototype.forEach.call(items, function (li) {
      if (li.getAttribute('data-cid') === String(found.id)) {
        try { li.scrollIntoView({ block: 'center' }); } catch (_) { /* older webview */ }
      }
    });
  }

  function onResolve(citation) {
    var id = citation && citation.id;
    if (id == null) { toast('This reference has no id to resolve.', 'error'); return; }
    var key = String(id);
    if (state.resolving[key]) return;
    state.resolving[key] = true;
    renderBody();

    call('citationsResolve', [id]).then(function (r) {
      if (!r.ok) { toast('Resolve failed: ' + r.error, 'error'); return; }
      var data = r.data;
      var patch = data && typeof data === 'object' && data.citation && typeof data.citation === 'object'
        ? data.citation : data;
      if (patch && typeof patch === 'object' && Object.keys(patch).length) {
        for (var i = 0; i < state.list.length; i++) {
          if (String(state.list[i].id) === key) {
            var updated = Object.assign({}, state.list[i], patch);
            updated.id = state.list[i].id;
            state.list[i] = updated;
            break;
          }
        }
        if (state.bookId != null) state.allLists[String(state.bookId)] = state.list.slice();
        toast('Metadata resolved.', 'info');
      } else {
        toast('No additional metadata was found for this reference.', 'info');
      }
    }).catch(function (e) {
      toast('Resolve failed: ' + ((e && e.message) || 'unknown error'), 'error');
    }).then(function () {
      delete state.resolving[key];
      if (state.active) renderBody();
    });
  }

  function onExtract() {
    var b = bridge();
    if (!b || state.bookId == null) { toast('Choose a book first.', 'error'); return; }
    var btn = state.nodes && state.nodes.extract;
    if (btn) { btn.disabled = true; btn.textContent = 'Starting…'; }

    // The locked bridge exposes extraction progress through jobsList/onEvent.
    // If the integration layer also exposes an explicit extract trigger, use it;
    // otherwise requesting the list is the only supported refresh path.
    var startP = typeof b.citationsExtract === 'function'
      ? call('citationsExtract', [state.bookId])
      : call('citationsList', [state.bookId]);
    var hasExplicit = typeof b.citationsExtract === 'function';

    startP.then(function (r) {
      if (!r.ok && hasExplicit) toast('Extract failed: ' + r.error, 'error');
      return call('jobsList', []);
    }).then(function (r) {
      if (r.ok) state.jobs = toList(r.data);
      renderProgress();
      scheduleJobPoll();
      if (!activeCitationJobs().length) {
        toast('No extraction job is running. References refresh when the Book Intelligence scan completes.', 'info');
        return loadAll();
      }
      toast('Extraction queued. Progress is shown above.', 'info');
    }).catch(function (e) {
      toast('Extract failed: ' + ((e && e.message) || 'unknown error'), 'error');
    }).then(function () {
      if (state.active) renderControls();
    });
  }

  function handleEvent(event) {
    if (!state.active || !event || typeof event !== 'object') return;
    var name = txt(event.name || event.type || event.event || event.channel);
    var payload = event.payload != null ? event.payload
      : (event.data != null ? event.data : event);
    var payloadType = payload && typeof payload === 'object'
      ? txt(payload.type || payload.jobType || payload.kind) : '';
    var relevant = /citation/i.test(name) || /citation/i.test(payloadType) || /job/i.test(name) || /job/i.test(payloadType);
    if (!relevant) return;
    if (state.reloadTimer) clearTimeout(state.reloadTimer);
    state.reloadTimer = setTimeout(function () {
      state.reloadTimer = null;
      if (state.active) loadAll();
    }, 150);
  }

  function subscribeEvents() {
    var b = bridge();
    if (!b || typeof b.onEvent !== 'function' || state.eventCb) return;
    state.eventCb = handleEvent;
    try {
      var unsub = b.onEvent(handleEvent);
      if (typeof unsub === 'function') state.eventUnsub = unsub;
    } catch (_) {
      state.eventCb = null;
    }
  }

  function unsubscribeEvents() {
    if (state.eventUnsub) {
      try { state.eventUnsub(); } catch (_) { /* non-fatal */ }
      state.eventUnsub = null;
    }
    var b = bridge();
    if (state.eventCb && b) {
      if (typeof b.offEvent === 'function') {
        try { b.offEvent(state.eventCb); } catch (_) { /* non-fatal */ }
      } else if (typeof b.removeListener === 'function') {
        try { b.removeListener('bookintel:event', state.eventCb); } catch (_) { /* non-fatal */ }
      }
    }
    state.eventCb = null;
  }

  /* --------------------------------------------------------------- lifecycle */

  function render(container, ctx) {
    state.host = container;
    state.ctx = ctx || {};
    state.books = toList(state.ctx.books);
    var stillValid = state.books.some(function (b) {
      return String(idOfBook(b)) === String(state.bookId);
    });
    if (!stillValid) state.bookId = state.books.length ? idOfBook(state.books[0]) : null;
    state.active = true;

    buildSkeleton();
    renderControls();
    renderAlert();
    renderProgress();
    renderBody();
    renderInsights();
    subscribeEvents();
    loadAll();
  }

  function activate() {
    state.active = true;
    subscribeEvents();
    if (state.jobs.length) scheduleJobPoll();
  }

  function deactivate() {
    state.active = false;
    unsubscribeEvents();
    if (state.reloadTimer) { clearTimeout(state.reloadTimer); state.reloadTimer = null; }
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }

  function tryRegister() {
    if (state.registered) return true;
    var B = (typeof window !== 'undefined' && window.BookIntel) || null;
    if (!B || typeof B.registerPanel !== 'function') return false;
    window.BookIntel.registerPanel(PANEL);
    state.registered = true;
    return true;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    if (!tryRegister()) {
      document.addEventListener('bookintel:ready', tryRegister);
      if (document.readyState === 'complete' || document.readyState === 'interactive') {
        setTimeout(tryRegister, 0);
      }
    }
  }

  return {
    panel: PANEL,
    render: render,
    activate: activate,
    deactivate: deactivate,
    register: tryRegister,
    state: state,
    helpers: {
      verifiedOf: verifiedOf, flagsOf: flagsOf, authorsOf: authorsOf,
      keyOf: keyOf, inLibraryOf: inLibraryOf, esc: esc, unwrap: unwrap,
      toList: toList, safeUrl: safeUrl, computeShared: computeShared,
      computeInfluential: computeInfluential
    }
  };
});
