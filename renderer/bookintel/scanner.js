/* Batch 4 — Feature 31: Book Scanner panel.
   Registers with the Book Intelligence shell and talks only to the preload
   bridge (ctx.api / window.flipbook.bookIntel). No mock data: every number and
   every field shown here comes from a real status()/jobsList()/metadata*
   response. Loaded as a plain browser script; no require, no new deps. */
(function () {
  'use strict';

  var BOOKINTEL = (typeof window !== 'undefined' && window.BookIntel) || null;
  var JOB_EVENT = 'bookintel:job';
  var DONE = ['done', 'completed', 'complete'];
  var FAILED = ['failed', 'error', 'errored'];
  var CANCELLED = ['cancelled', 'canceled'];
  var ACTIVE = ['queued', 'running', 'paused', 'retrying', 'progress'];
  var SKIP_FIELDS = new Set([
    'sources', 'history', 'conflicts', 'confidence', 'scanconfidence',
    'scanstatus', 'documentid', 'bookid', 'id', 'metadata', 'fields',
    'result', 'data', 'raw', 'overrides', 'original', 'useroverrides'
  ]);

  var state = {
    container: null,
    root: null,
    ctx: {},
    active: false,
    disposed: false,
    loading: false,
    seq: 0,
    metaSeq: 0,
    status: null,
    statusError: null,
    jobs: [],
    jobsError: null,
    books: [],
    booksError: null,
    singleBookId: null,
    selectedBookId: null,
    selectionTouched: false,
    batchSelection: new Set(),
    batchOpen: false,
    networkOptIn: false,
    metadata: null,
    metadataBookId: null,
    metadataError: null,
    history: [],
    historyError: null,
    metadataLoading: false,
    correctionField: null,
    correctionBusy: false,
    busyJobs: new Set(),
    unsubscribe: null,
    refreshTimer: null,
    geminiProfile: null,
    geminiCards: null,
    geminiLoading: false,
    geminiError: null,
    geminiBookId: null
  };

  var regions = {};

  /* ---------------------------------------------------------------- helpers */

  function fallbackEl(tag, attrs, children) {
    var node = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') node.className = String(v);
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'html') node.innerHTML = String(v);
      else if (k.indexOf('on') === 0 && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else node.setAttribute(k, String(v));
    });
    var list = Array.isArray(children) ? children : (children == null ? [] : [children]);
    list.forEach(function (child) {
      if (child == null) return;
      node.appendChild(typeof child === 'string' || typeof child === 'number'
        ? document.createTextNode(String(child)) : child);
    });
    return node;
  }

  function h(tag, attrs, children) {
    if (BOOKINTEL && typeof BOOKINTEL.el === 'function') return BOOKINTEL.el(tag, attrs, children);
    return fallbackEl(tag, attrs, children);
  }

  function esc(value) {
    if (BOOKINTEL && typeof BOOKINTEL.escapeHtml === 'function') return BOOKINTEL.escapeHtml(value);
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function pct(n) {
    if (BOOKINTEL && typeof BOOKINTEL.formatPct === 'function') return BOOKINTEL.formatPct(n);
    var v = Math.max(0, Math.min(1, Number(n) || 0));
    return Math.round(v * 100) + '%';
  }

  function finite(n, fallback) {
    if (n == null || n === '') return fallback === undefined ? null : fallback;
    var v = Number(n);
    return Number.isFinite(v) ? v : (fallback === undefined ? null : fallback);
  }

  function clamp01(n) { return Math.max(0, Math.min(1, Number(n) || 0)); }

  function lower(v) { return String(v == null ? '' : v).trim().toLowerCase(); }

  function humanize(key) {
    var s = String(key == null ? '' : key)
      .replace(/[_-]+/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/\b\w/g, function (c) { return c.toUpperCase(); })
      .trim();
    return s || 'Field';
  }

  function display(value) {
    if (value == null || value === '') return '';
    if (Array.isArray(value)) return value.map(display).filter(Boolean).join(', ');
    if (typeof value === 'object') {
      try { return JSON.stringify(value); } catch (_) { return ''; }
    }
    return String(value);
  }

  function errorMessage(err) {
    if (err && err.message) return String(err.message);
    if (typeof err === 'string') return err;
    return 'The Book Intelligence API is unavailable.';
  }

  function isMounted() {
    return !state.disposed && !!state.container && !!state.root &&
      (typeof document === 'undefined' || document.contains(state.root));
  }

  function getApi() {
    var ctxApi = state.ctx && state.ctx.api;
    if (ctxApi && typeof ctxApi === 'object') return ctxApi;
    if (typeof window === 'undefined') return null;
    if (window.BookIntel && window.BookIntel.api) return window.BookIntel.api;
    return (window.flipbook && window.flipbook.bookIntel) || null;
  }

  function unwrap(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res;
    if (res.ok === false && 'error' in res) {
      var err = new Error((res.error && res.error.message) || 'Request failed');
      err.code = res.error && res.error.code;
      err.retryable = res.error && res.error.retryable;
      throw err;
    }
    if (res.ok === true && 'data' in res) return res.data;
    return res;
  }

  function call(name) {
    var api = getApi();
    if (!api || typeof api[name] !== 'function') {
      return Promise.reject(new Error('Book Intelligence API method "' + name + '" is unavailable.'));
    }
    var args = Array.prototype.slice.call(arguments, 1);
    try { return Promise.resolve(api[name].apply(api, args)).then(unwrap); }
    catch (err) { return Promise.reject(err); }
  }

  function notify(message, kind) {
    try {
      if (state.ctx && typeof state.ctx.toast === 'function') state.ctx.toast(message, { kind: kind || 'error' });
    } catch (_) { /* toast is cosmetic; never let it break a data action */ }
    setLive(message, kind || 'error');
  }

  function setLive(message, kind) {
    if (!regions.live) return;
    regions.live.textContent = message || '';
    regions.live.setAttribute('data-kind', kind || 'info');
  }

  function setRegion(region, children) {
    if (!region) return;
    var list = (Array.isArray(children) ? children : [children]).filter(Boolean);
    if (typeof region.replaceChildren === 'function') region.replaceChildren.apply(region, list);
    else {
      region.innerHTML = '';
      list.forEach(function (c) { region.appendChild(c); });
    }
  }

  function withFocusRestore(region, fn) {
    var active = typeof document === 'undefined' ? null : document.activeElement;
    var key = active && region && region.contains(active) ? active.getAttribute('data-focus') : null;
    fn();
    if (!key || !region) return;
    var candidates = region.querySelectorAll('[data-focus]');
    for (var i = 0; i < candidates.length; i += 1) {
      if (candidates[i].getAttribute('data-focus') === key) {
        try { candidates[i].focus({ preventScroll: true }); } catch (_) { candidates[i].focus(); }
        return;
      }
    }
  }

  function findRegionChild(region, role) {
    if (!region) return null;
    return region.querySelector('[data-role="' + role + '"]');
  }

  /* ------------------------------------------------------------ normalizers */

  function normalizeBooks(raw) {
    if (!raw) return [];
    var arr = Array.isArray(raw) ? raw
      : (Array.isArray(raw.books) ? raw.books : (Array.isArray(raw.data) ? raw.data : []));
    return arr.map(function (b, i) {
      if (b == null) return null;
      if (typeof b === 'number' || typeof b === 'string') return { id: b, title: String(b) };
      var id = b.id != null ? b.id : (b.bookId != null ? b.bookId : (b.book_id != null ? b.book_id : b.documentId));
      if (id == null) id = b.document_id;
      if (id == null) return null;
      var title = b.title != null ? b.title : (b.name != null ? b.name
        : (b.fileName != null ? b.fileName : (b.filename != null ? b.filename : b.path)));
      return { id: id, title: display(title) || ('Document ' + (i + 1)) };
    }).filter(Boolean);
  }

  function normalizeOneJob(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = raw.id != null ? raw.id : raw.jobId;
    if (id == null) return null;
    var progress = finite(raw.progress, 0);
    var total = finite(raw.total, 1) || 1;
    var ratio = total > 1 ? clamp01(progress / total) : clamp01(progress > 1 ? progress / 100 : progress);
    return {
      id: id,
      type: String(raw.type || ''),
      documentId: raw.documentId != null ? raw.documentId
        : (raw.document_id != null ? raw.document_id : raw.bookId),
      status: lower(raw.status || 'queued'),
      ratio: ratio,
      percent: Math.round(ratio * 100),
      message: display(raw.message || ''),
      error: display(raw.error || ''),
      retryCount: finite(raw.retryCount, 0) || 0,
      updatedAt: raw.updatedAt != null ? raw.updatedAt : raw.updated_at
    };
  }

  function normalizeJobs(raw) {
    if (!raw) return [];
    var arr = Array.isArray(raw) ? raw : (Array.isArray(raw.jobs) ? raw.jobs : []);
    return arr.map(normalizeOneJob).filter(Boolean);
  }

  function normalizeSource(raw) {
    if (!raw || typeof raw !== 'object') {
      return { field: '', value: display(raw), source: '', reliability: null, confidence: null, observedAt: null };
    }
    return {
      field: String(raw.field != null ? raw.field : (raw.name != null ? raw.name : '')),
      value: display(raw.value != null ? raw.value : raw.text),
      source: String(raw.source != null ? raw.source : (raw.sourceName != null ? raw.sourceName : (raw.provider || ''))),
      reliability: finite(raw.reliability),
      confidence: finite(raw.confidence),
      observedAt: raw.observedAt != null ? raw.observedAt
        : (raw.observed_at != null ? raw.observed_at : raw.timestamp)
    };
  }

  function normalizeConflicts(raw) {
    if (!raw) return [];
    var arr = Array.isArray(raw) ? raw : (Array.isArray(raw.conflicts) ? raw.conflicts : []);
    return arr.map(function (c) {
      if (!c || typeof c !== 'object') return { field: String(c || ''), note: '' };
      return {
        field: String(c.field != null ? c.field : (c.name || '')),
        note: display(c.note != null ? c.note : (c.message || c.reason || ''))
      };
    });
  }

  function sameField(a, b) { return lower(a) === lower(b) && String(a || '') !== ''; }

  function normalizeMetadata(raw, bookId) {
    if (!raw || typeof raw !== 'object') return null;
    var src = raw;
    if (raw.fields == null && raw.metadata == null && raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) src = raw.data;
    var holder = src.fields && typeof src.fields === 'object' && !Array.isArray(src.fields) ? src.fields
      : (src.metadata && typeof src.metadata === 'object' && !Array.isArray(src.metadata) ? src.metadata
        : (Array.isArray(src.fields) ? src.fields
          : (Array.isArray(src.metadata) ? src.metadata : src)));

    var fields = [];
    var keys = Array.isArray(holder)
      ? holder.map(function (item, i) { return item && typeof item === 'object' && item.key != null ? String(item.key) : 'field_' + (i + 1); })
      : Object.keys(holder);
    keys.forEach(function (key, index) {
      if (SKIP_FIELDS.has(lower(key)) || key.charAt(0) === '_') return;
      var entry = Array.isArray(holder) ? holder[index] : holder[key];
      if (Array.isArray(entry) && entry.length && entry[0] && typeof entry[0] === 'object' && 'key' in entry[0]) {
        entry = entry[0];
      }
      var value = '';
      var confidence = null;
      var sources = [];
      var conflict = false;
      if (Array.isArray(entry)) {
        value = display(entry);
      } else if (entry && typeof entry === 'object') {
        var rawValue = entry.value != null ? entry.value
          : (entry.text != null ? entry.text : entry.normalized);
        value = display(rawValue);
        confidence = finite(entry.confidence);
        if (Array.isArray(entry.sources)) sources = entry.sources.map(normalizeSource);
        conflict = !!(entry.conflict || entry.conflicted || entry.hasConflict);
      } else {
        value = display(entry);
      }
      fields.push({ key: key, label: humanize(key), value: value, confidence: confidence, sources: sources, conflict: conflict });
    });

    var globalSources = Array.isArray(src.sources) ? src.sources.map(normalizeSource) : [];
    fields.forEach(function (field) {
      if (!field.sources.length) {
        field.sources = globalSources.filter(function (s) { return sameField(s.field, field.key); });
      }
      if (field.confidence == null) {
        var cs = field.sources.map(function (s) { return s.confidence; })
          .filter(function (n) { return typeof n === 'number'; });
        if (cs.length) field.confidence = Math.max.apply(null, cs);
      }
      if (!field.conflict) {
        var values = {};
        field.sources.forEach(function (s) {
          var v = lower(s.value);
          if (v) values[v] = true;
        });
        var distinct = Object.keys(values);
        if (distinct.length > 1) field.conflict = true;
      }
    });

    var conflicts = normalizeConflicts(src.conflicts);
    conflicts.forEach(function (c) {
      fields.forEach(function (field) { if (sameField(c.field, field.key)) field.conflict = true; });
    });

    return {
      bookId: bookId,
      fields: fields,
      sources: globalSources,
      conflicts: conflicts,
      scanConfidence: finite(src.scanConfidence != null ? src.scanConfidence : src.confidence),
      scanStatus: src.scanStatus != null ? String(src.scanStatus) : null,
      docType: display(src.docType != null ? src.docType : src.documentType),
      language: display(src.language)
    };
  }

  function normalizeHistory(raw) {
    if (!raw) return [];
    var arr = Array.isArray(raw) ? raw
      : (Array.isArray(raw.history) ? raw.history
        : (Array.isArray(raw.sources) ? raw.sources : (Array.isArray(raw.entries) ? raw.entries : [])));
    return arr.map(function (e) { return normalizeSource(e); }).filter(function (e) {
      return e.source || e.value || e.field;
    });
  }

  function bookLabel(id) {
    for (var i = 0; i < state.books.length; i += 1) {
      if (String(state.books[i].id) === String(id)) return state.books[i].title;
    }
    return id == null ? 'Unknown document' : ('Document #' + id);
  }

  function statusWord(status) {
    var map = {
      done: 'Done', completed: 'Done', complete: 'Done', failed: 'Failed', error: 'Failed',
      running: 'Running', progress: 'Running', queued: 'Queued', paused: 'Paused',
      retrying: 'Retrying', cancelled: 'Cancelled', canceled: 'Cancelled'
    };
    return map[status] || status || 'Unknown';
  }

  function statusClass(status) {
    if (DONE.indexOf(status) >= 0) return 'is-done';
    if (FAILED.indexOf(status) >= 0) return 'is-failed';
    if (CANCELLED.indexOf(status) >= 0) return 'is-cancelled';
    if (status === 'running' || status === 'progress') return 'is-running';
    if (status === 'paused') return 'is-paused';
    return 'is-queued';
  }

  /* ------------------------------------------------------------ small parts */

  function skeleton(label) {
    return h('div', { class: 'bi-scanner-loading', role: 'status', 'aria-live': 'polite' }, [
      h('span', { class: 'bi-scanner-skeleton', 'aria-hidden': 'true' }),
      h('span', { text: label })
    ]);
  }

  function emptyNode(message) {
    return h('div', { class: 'bi-empty', role: 'status', text: message });
  }

  function errorNode(err, action, label) {
    return h('div', { class: 'bi-error', role: 'alert' }, [
      h('p', { class: 'bi-scanner-error-text', text: errorMessage(err) }),
      h('button', {
        type: 'button', class: 'bi-btn', 'data-action': action,
        'data-focus': action, 'aria-label': label || 'Retry',
        text: label || 'Retry'
      })
    ]);
  }

  function statCard(label, value, note) {
    return h('article', { class: 'bi-card bi-scanner-stat', 'aria-label': label }, [
      h('p', { class: 'bi-scanner-stat-label', text: label }),
      h('p', { class: 'bi-scanner-stat-value', text: value }),
      h('p', { class: 'bi-scanner-stat-note bi-muted', text: note })
    ]);
  }

  function bar(value, label) {
    var ratio = clamp01(value);
    return h('div', {
      class: 'bi-bar bi-scanner-progress', role: 'progressbar',
      'aria-valuemin': '0', 'aria-valuemax': '100',
      'aria-valuenow': String(Math.round(ratio * 100)),
      'aria-label': label || 'Confidence'
    }, [h('span', { style: { width: pct(ratio) } })]);
  }

  function jobButton(action, id, label, ariaLabel, extraClass) {
    var key = action + ':' + id;
    var busy = state.busyJobs.has(key);
    return h('button', {
      type: 'button',
      class: 'bi-btn bi-scanner-btn' + (extraClass ? ' ' + extraClass : ''),
      'data-action': action, 'data-id': String(id),
      'data-focus': key, 'title': ariaLabel, 'aria-label': ariaLabel,
      disabled: busy ? true : false,
      text: busy ? '…' : label
    });
  }

  function scanOptions() {
    return { network: state.networkOptIn === true };
  }

  /* ------------------------------------------------------------ rendering */

  function renderOverview() {
    var region = regions.overview;
    if (!region) return;
    withFocusRestore(region, function () {
      if (state.loading && !state.status) {
        setRegion(region, [
          skeleton('Loading scanner status…'), skeleton('Loading job history…'),
          skeleton('Loading confidence…'), skeleton('Loading privacy status…')
        ]);
        return;
      }
      var jobs = state.jobs;
      var scannedIds = {};
      var pending = 0;
      jobs.forEach(function (job) {
        if (DONE.indexOf(job.status) >= 0 && job.documentId != null) scannedIds[String(job.documentId)] = true;
        if (ACTIVE.indexOf(job.status) >= 0 && DONE.indexOf(job.status) < 0) pending += 1;
      });
      var scanned = Object.keys(scannedIds).length || jobs.filter(function (j) { return DONE.indexOf(j.status) >= 0; }).length;

      var confidenceValue = null;
      var confidenceNote = 'No confidence data reported';
      var s = state.status && typeof state.status === 'object' ? state.status : null;
      if (s) {
        var reported = s.averageConfidence != null ? s.averageConfidence
          : (s.confidenceAvg != null ? s.confidenceAvg : (s.avgConfidence != null ? s.avgConfidence : s.scanConfidenceAvg));
        confidenceValue = finite(reported);
        if (confidenceValue != null) confidenceNote = 'Reported by status()';
      }
      if (confidenceValue == null && state.metadata && state.metadata.fields.length) {
        var cs = state.metadata.fields.map(function (f) { return f.confidence; })
          .filter(function (n) { return typeof n === 'number'; });
        if (cs.length) {
          confidenceValue = cs.reduce(function (a, b) { return a + b; }, 0) / cs.length;
          confidenceNote = 'Selected document only';
        }
      }
      if (s && s.jobs && typeof s.jobs === 'object' && !Object.keys(scannedIds).length) {
        var reportedDone = finite(s.jobs.done, 0);
        if (reportedDone != null && !jobs.length) scanned = reportedDone;
      }

      var localOnly = s ? s.localOnly !== false : true;
      var privacy = state.networkOptIn ? 'Network opted in' : (localOnly ? 'Local only' : 'Network allowed');
      var privacyNote = state.networkOptIn
        ? 'New scans may look up metadata online'
        : (s && s.localOnly === false ? 'status() reports network allowed' : 'No network calls for new scans');

      var cards = [
        statCard('Scanned documents', String(scanned), 'From completed job history'),
        statCard('Pending jobs', String(pending), 'Queued, running or paused'),
        statCard('Average confidence', confidenceValue == null ? '—' : pct(confidenceValue), confidenceNote),
        statCard('Privacy', privacy, privacyNote)
      ];
      if (state.statusError) {
        cards.push(h('div', { class: 'bi-scanner-overview-error', role: 'alert' }, [
          errorNode(state.statusError, 'retry-status', 'Retry status')
        ]));
      }
      setRegion(region, cards);
    });
  }

  function renderScanControls() {
    var region = regions.scan;
    if (!region) return;
    withFocusRestore(region, function () {
      if (state.loading && !state.books.length && !state.booksError) {
        setRegion(region, skeleton('Loading library documents…'));
        return;
      }
      if (state.booksError && !state.books.length) {
        setRegion(region, errorNode(state.booksError, 'refresh', 'Retry library load'));
        return;
      }
      if (!state.books.length) {
        setRegion(region, [
          emptyNode('No library documents are available. Add a document to your library, then refresh to scan it.'),
          h('button', {
            type: 'button', class: 'bi-btn', 'data-action': 'refresh',
            'data-focus': 'refresh', 'aria-label': 'Refresh library documents', text: 'Refresh library'
          })
        ]);
        return;
      }

      if (!state.singleBookId || !state.books.some(function (b) { return String(b.id) === String(state.singleBookId); })) {
        state.singleBookId = state.books[0].id;
      }
      state.batchSelection = new Set(Array.from(state.batchSelection).filter(function (id) {
        return state.books.some(function (b) { return String(b.id) === String(id); });
      }));

      var options = state.books.map(function (b) {
        return h('option', {
          value: String(b.id),
          selected: String(b.id) === String(state.singleBookId) ? true : false,
          text: b.title
        });
      });
      var batchItems = state.books.map(function (b) {
        var checked = state.batchSelection.has(String(b.id));
        return h('label', { class: 'bi-scanner-batch-item' }, [
          h('input', {
            type: 'checkbox', 'data-action': 'batch-item', 'data-id': String(b.id),
            checked: checked ? true : false
          }),
          h('span', { text: b.title })
        ]);
      });

      setRegion(region, [
        h('div', { class: 'bi-scanner-field' }, [
          h('label', {
            class: 'bi-scanner-field-label', 'for': 'bi-scanner-book-select', text: 'Document to scan'
          }),
          h('select', {
            id: 'bi-scanner-book-select', class: 'bi-select bi-scanner-select',
            'data-action': 'select-book', 'data-focus': 'select-book',
            'aria-label': 'Document to scan'
          }, options)
        ]),
        h('div', { class: 'bi-scanner-actions' }, [
          h('button', {
            type: 'button', class: 'bi-btn primary', 'data-action': 'scan-one',
            'data-focus': 'scan-one', 'aria-label': 'Scan the selected document', text: 'Scan selected'
          }),
          h('button', {
            type: 'button', class: 'bi-btn', 'data-action': 'scan-all',
            'data-focus': 'scan-all', 'aria-label': 'Scan all ' + state.books.length + ' documents',
            text: 'Scan all (' + state.books.length + ')'
          }),
          h('button', {
            type: 'button', class: 'bi-btn gemini', 'data-action': 'gemini-profile-selected',
            'data-focus': 'gemini-profile-selected', 'aria-label': 'Analyze and profile the selected document with Gemini',
            disabled: state.geminiLoading ? true : false,
            text: state.geminiLoading ? 'Profiling…' : '✦ Profile with Gemini'
          })
        ]),
        h('label', { class: 'bi-scanner-toggle' }, [
          h('input', {
            type: 'checkbox', role: 'switch', 'data-action': 'network-toggle',
            'data-focus': 'network-toggle', 'aria-label': 'Allow network metadata lookups',
            checked: state.networkOptIn ? true : false,
            'aria-checked': state.networkOptIn ? 'true' : 'false'
          }),
          h('span', { class: 'bi-scanner-toggle-copy' }, [
            h('span', { class: 'bi-scanner-toggle-title', text: 'Network metadata lookups' }),
            h('span', { class: 'bi-scanner-note', text: 'Off by default. Document contents and reading history are never uploaded.' })
          ])
        ]),
        h('details', {
          class: 'bi-scanner-batch', open: state.batchOpen ? true : false,
          'data-focus': 'batch-details'
        }, [
          h('summary', { class: 'bi-scanner-batch-summary', text: 'Batch select' }),
          h('div', { class: 'bi-scanner-batch-list' }, batchItems),
          h('div', { class: 'bi-scanner-actions' }, [
            h('button', {
              type: 'button', class: 'bi-btn', 'data-action': 'scan-batch',
              'data-focus': 'scan-batch', 'aria-label': 'Scan ' + state.batchSelection.size + ' selected documents',
              disabled: state.batchSelection.size ? false : true,
              text: 'Scan batch (' + state.batchSelection.size + ')'
            }),
            h('button', {
              type: 'button', class: 'bi-btn', 'data-action': 'batch-clear',
              'data-focus': 'batch-clear', 'aria-label': 'Clear batch selection',
              disabled: state.batchSelection.size ? false : true, text: 'Clear'
            })
          ])
        ])
      ]);
    });
  }

  function renderJobs() {
    var region = regions.jobs;
    if (!region) return;
    withFocusRestore(region, function () {
      if (state.loading && !state.jobs.length && !state.jobsError) {
        setRegion(region, skeleton('Loading scan jobs…'));
        return;
      }
      if (state.jobsError && !state.jobs.length) {
        setRegion(region, errorNode(state.jobsError, 'retry-jobs', 'Retry job list'));
        return;
      }
      if (!state.jobs.length) {
        setRegion(region, emptyNode('No scan jobs yet. Scan a document to see live progress here.'));
        return;
      }
      var items = state.jobs.map(function (job) {
        var actions = [];
        if (job.status === 'running' || job.status === 'queued') {
          actions.push(jobButton('job-pause', job.id, 'Pause', 'Pause job ' + job.id));
          actions.push(jobButton('job-cancel', job.id, 'Cancel', 'Cancel job ' + job.id));
        } else if (job.status === 'paused') {
          actions.push(jobButton('job-resume', job.id, 'Resume', 'Resume job ' + job.id));
          actions.push(jobButton('job-cancel', job.id, 'Cancel', 'Cancel job ' + job.id));
        } else if (FAILED.indexOf(job.status) >= 0 || CANCELLED.indexOf(job.status) >= 0) {
          actions.push(jobButton('job-retry', job.id, 'Retry', 'Retry job ' + job.id));
        }
        var children = [
          h('div', { class: 'bi-spread bi-scanner-job-top' }, [
            h('span', { class: 'bi-pill bi-scanner-pill ' + statusClass(job.status), text: statusWord(job.status) }),
            h('span', { class: 'bi-scanner-job-id bi-mono', text: '#' + job.id })
          ]),
          h('p', { class: 'bi-scanner-job-title', text: bookLabel(job.documentId) })
        ];
        if (job.message) children.push(h('p', { class: 'bi-scanner-message bi-muted', text: job.message }));
        if (job.error) children.push(h('p', { class: 'bi-scanner-message bi-scanner-error-text', role: 'status', text: job.error }));
        if (ACTIVE.indexOf(job.status) >= 0) {
          children.push(h('div', { class: 'bi-scanner-progress-wrap' }, [
            bar(job.ratio, 'Progress for job ' + job.id),
            h('span', { class: 'bi-scanner-pct bi-mono', text: pct(job.ratio) })
          ]));
        }
        if (actions.length) children.push(h('div', { class: 'bi-scanner-job-actions' }, actions));
        return h('li', { class: 'bi-scanner-job', 'data-job-id': String(job.id) }, children);
      });
      setRegion(region, h('ul', { class: 'bi-list bi-scanner-joblist' }, items));
    });
  }

  function renderInspector() {
    var region = regions.inspector;
    if (!region) return;
    withFocusRestore(region, function () {
      var controls = [];
      if (!state.books.length) {
        controls.push(emptyNode('No library documents are available to inspect.'));
      } else {
        if (state.selectedBookId == null && !state.selectionTouched) {
          state.selectedBookId = state.books[0].id;
        }
        controls.push(h('div', { class: 'bi-scanner-field' }, [
          h('label', {
            class: 'bi-scanner-field-label', 'for': 'bi-scanner-inspect-select', text: 'Document to inspect'
          }),
          h('select', {
            id: 'bi-scanner-inspect-select', class: 'bi-select bi-scanner-select',
            'data-action': 'select-inspector', 'data-focus': 'select-inspector',
            'aria-label': 'Document to inspect'
          }, state.books.map(function (b) {
            return h('option', {
              value: String(b.id),
              selected: String(b.id) === String(state.selectedBookId) ? true : false,
              text: b.title
            });
          }))
        ]));
        controls.push(h('button', {
          type: 'button', class: 'bi-btn', 'data-action': 'load-metadata',
          'data-focus': 'load-metadata', 'aria-label': 'Reload metadata for the selected document',
          text: 'Reload metadata'
        }));
        controls.push(h('button', {
          type: 'button', class: 'bi-btn gemini', 'data-action': 'gemini-profile-inspected',
          'data-focus': 'gemini-profile-inspected', 'aria-label': 'Analyze and profile this document with Gemini',
          disabled: state.geminiLoading ? true : false,
          text: state.geminiLoading ? 'Profiling…' : '✦ Analyze with Gemini'
        }));
      }
      setRegion(regions.inspectorControls, controls);

      if (regions.geminiProfile) {
        if (state.geminiLoading) {
          setRegion(regions.geminiProfile, h('div', { class: 'bi-gemini-inline', role: 'status', text: '✦ Analyzing & profiling book with Gemini…' }));
        } else if (state.geminiError && BOOKINTEL && BOOKINTEL.gemini) {
          setRegion(regions.geminiProfile, BOOKINTEL.gemini.renderError(state.geminiError, function () {
            void runGeminiProfile(state.selectedBookId);
          }));
        } else if (state.geminiProfile && String(state.geminiBookId) === String(state.selectedBookId) && BOOKINTEL && BOOKINTEL.gemini) {
          var gpHost = h('div', {});
          BOOKINTEL.gemini.renderProfileCard(gpHost, state.geminiProfile, state.geminiCards);
          setRegion(regions.geminiProfile, gpHost);
        } else {
          setRegion(regions.geminiProfile, null);
        }
      }

      if (state.selectedBookId == null) {
        setRegion(regions.metadata, emptyNode('Choose a document to inspect its extracted metadata.'));
        setRegion(regions.history, null);
        return;
      }
      if (state.metadataLoading) {
        setRegion(regions.metadata, skeleton('Loading extracted metadata…'));
        setRegion(regions.history, skeleton('Loading provenance…'));
        return;
      }
      if (state.metadataError) {
        setRegion(regions.metadata, errorNode(state.metadataError, 'retry-metadata', 'Retry metadata'));
        setRegion(regions.history, state.historyError ? errorNode(state.historyError, 'retry-history', 'Retry provenance') : null);
        return;
      }
      if (!state.metadata || !state.metadata.fields.length) {
        setRegion(regions.metadata, emptyNode('No metadata has been extracted for this document yet. Scan it first.'));
        setRegion(regions.history, state.historyError ? errorNode(state.historyError, 'retry-history', 'Retry provenance') : null);
        return;
      }

      var meta = state.metadata;
      var strip = [];
      if (meta.scanStatus) strip.push(h('span', { class: 'bi-pill', text: 'Scan: ' + statusWord(lower(meta.scanStatus)) }));
      if (meta.docType) strip.push(h('span', { class: 'bi-pill', text: 'Type: ' + meta.docType }));
      if (meta.language) strip.push(h('span', { class: 'bi-pill', text: 'Language: ' + meta.language }));
      if (meta.scanConfidence != null) strip.push(h('span', { class: 'bi-pill', text: 'Scan confidence: ' + pct(meta.scanConfidence) }));

      var fieldRows = meta.fields.map(function (field) {
        var valueText = field.value || 'No value reported';
        var children = [
          h('div', { class: 'bi-spread bi-scanner-field-top' }, [
            h('span', { class: 'bi-scanner-field-name', text: field.label }),
            field.conflict ? h('span', {
              class: 'bi-scanner-conflict', role: 'note',
              'aria-label': 'Conflicting sources for ' + field.label, text: 'Conflict'
            }) : null
          ]),
          h('div', { class: 'bi-scanner-field-value', html: esc(valueText) }),
          h('div', { class: 'bi-scanner-confidence' }, [
            bar(field.confidence, 'Confidence for ' + field.label),
            h('span', {
              class: 'bi-scanner-pct bi-mono',
              text: field.confidence == null ? 'Not reported' : pct(field.confidence)
            })
          ])
        ];
        return h('li', {
          class: 'bi-scanner-field-row' + (field.conflict ? ' is-conflict' : ''),
          'data-field': field.key
        }, children);
      });

      var correctionFields = meta.fields.map(function (field) {
        return h('option', {
          value: field.key,
          selected: field.key === state.correctionField ? true : false,
          text: field.label
        });
      });
      var initialField = state.correctionField || meta.fields[0].key;
      var initialValue = '';
      meta.fields.forEach(function (f) { if (f.key === initialField) initialValue = f.value; });

      var correctionForm = h('form', {
        class: 'bi-scanner-form', 'data-form': 'correction',
        'aria-label': 'Correct extracted metadata'
      }, [
        h('div', { class: 'bi-scanner-form-row' }, [
          h('label', {
            class: 'bi-scanner-field-label', 'for': 'bi-scanner-correct-field', text: 'Field to correct'
          }),
          h('select', {
            id: 'bi-scanner-correct-field', class: 'bi-select bi-scanner-select',
            'data-role': 'field', 'data-action': 'correction-field',
            'data-focus': 'correction-field', 'aria-label': 'Field to correct'
          }, correctionFields)
        ]),
        h('div', { class: 'bi-scanner-form-row' }, [
          h('label', {
            class: 'bi-scanner-field-label', 'for': 'bi-scanner-correct-value', text: 'Corrected value'
          }),
          h('input', {
            id: 'bi-scanner-correct-value', class: 'bi-input', type: 'text',
            'data-role': 'value', 'data-focus': 'correction-value',
            'aria-label': 'Corrected value', autocomplete: 'off', value: initialValue
          })
        ]),
        h('div', { class: 'bi-scanner-actions' }, [
          h('button', {
            type: 'submit', class: 'bi-btn primary', 'data-focus': 'correction-save',
            'aria-label': 'Save metadata correction', disabled: state.correctionBusy ? true : false,
            text: state.correctionBusy ? 'Saving…' : 'Save correction'
          })
        ])
      ]);

      setRegion(regions.metadata, [
        strip.length ? h('div', { class: 'bi-scanner-meta-strip' }, strip) : null,
        h('ul', { class: 'bi-scanner-fieldlist' }, fieldRows),
        h('div', { class: 'bi-scanner-correct' }, [
          h('h4', { class: 'bi-section-title bi-scanner-subtitle', text: 'Correct a field' }),
          correctionForm
        ])
      ]);

      if (state.historyError) {
        setRegion(regions.history, errorNode(state.historyError, 'retry-history', 'Retry provenance'));
      } else if (!state.history.length) {
        setRegion(regions.history, emptyNode('No provenance records have been reported for this document.'));
      } else {
        setRegion(regions.history, h('ul', { class: 'bi-list bi-scanner-history' }, state.history.map(function (entry) {
          return h('li', { class: 'bi-scanner-source' }, [
            h('div', { class: 'bi-spread bi-scanner-source-top' }, [
              h('span', { class: 'bi-scanner-source-name', text: entry.source || 'Unknown source' }),
              entry.reliability != null
                ? h('span', { class: 'bi-scanner-source-reliability bi-mono', text: 'Reliability ' + pct(entry.reliability) })
                : h('span', { class: 'bi-scanner-source-reliability bi-muted', text: 'Reliability not reported' })
            ]),
            h('p', { class: 'bi-scanner-source-value', html: esc(entry.value || 'No value reported') }),
            h('p', { class: 'bi-scanner-source-meta bi-muted' }, [
              h('span', { text: entry.field ? humanize(entry.field) : 'Unspecified field' }),
              entry.confidence != null ? h('span', { text: ' · Confidence ' + pct(entry.confidence) }) : null,
              entry.observedAt ? h('span', { text: ' · ' + display(entry.observedAt) }) : null
            ])
          ]);
        })));
      }
    });
  }

  function renderAll() {
    renderOverview();
    renderScanControls();
    renderJobs();
    renderInspector();
  }

  /* --------------------------------------------------------------- loading */

  async function loadBooks() {
    var raw = state.ctx && state.ctx.books;
    if (typeof raw === 'function') {
      try { raw = await raw(); } catch (err) { state.booksError = err; raw = []; }
    }
    if (raw && typeof raw.then === 'function') raw = await raw;
    state.books = normalizeBooks(raw);
    state.booksError = null;
    if (!state.books.some(function (b) { return String(b.id) === String(state.singleBookId); })) {
      state.singleBookId = state.books.length ? state.books[0].id : null;
    }
    if (!state.selectionTouched && state.selectedBookId == null && state.books.length) {
      state.selectedBookId = state.books[0].id;
    }
  }

  async function loadAll(options) {
    options = options || {};
    if (!state.disposed) state.active = true;
    if (!isMounted()) return;
    var token = ++state.seq;
    state.loading = true;
    renderOverview();
    try { await loadBooks(); }
    catch (err) { state.booksError = err; state.books = []; }

    var results = await Promise.all([
      call('status').then(function (v) { return { v: v }; }, function (e) { return { e: e }; }),
      call('jobsList', { limit: 200 }).then(function (v) { return { v: v }; }, function (e) { return { e: e }; })
    ]);
    if (token !== state.seq || !isMounted()) return;

    if (results[0].e) { state.statusError = results[0].e; }
    else {
      state.statusError = null;
      if (results[0].v && typeof results[0].v === 'object') state.status = results[0].v;
    }
    if (results[1].e) { state.jobsError = results[1].e; }
    else {
      state.jobsError = null;
      state.jobs = normalizeJobs(results[1].v);
    }
    state.loading = false;
    renderAll();
    if (state.selectedBookId != null && state.metadataBookId !== state.selectedBookId) {
      loadMetadata(state.selectedBookId);
    }
  }

  async function runGeminiProfile(bookId) {
    if (bookId == null || !isMounted()) return;
    var bridge = api();
    if (!bridge || typeof bridge.geminiProfile !== 'function') {
      state.geminiError = new Error('Gemini profiling bridge is unavailable.');
      state.geminiBookId = bookId;
      renderInspector();
      return;
    }
    state.geminiLoading = true;
    state.geminiError = null;
    state.geminiBookId = bookId;
    renderScanControls();
    renderInspector();
    try {
      var rawProfile = await bridge.geminiProfile(bookId, {});
      var profileData = BOOKINTEL && BOOKINTEL.gemini ? BOOKINTEL.gemini.unwrap(rawProfile) : rawProfile;
      var cardsData = null;
      if (typeof bridge.geminiStudyCards === 'function') {
        try {
          var rawCards = await bridge.geminiStudyCards(bookId, {});
          cardsData = BOOKINTEL && BOOKINTEL.gemini ? BOOKINTEL.gemini.unwrap(rawCards) : rawCards;
        } catch (_) {}
      }
      state.geminiProfile = profileData;
      state.geminiCards = cardsData;
      state.geminiLoading = false;
      setLive('Gemini book profile ready.', 'info');
    } catch (err) {
      state.geminiLoading = false;
      state.geminiError = err;
      setLive(err && err.message ? err.message : 'Gemini profile failed.', 'error');
    }
    renderScanControls();
    renderInspector();
  }

  async function loadMetadata(bookId) {
    if (bookId == null || !isMounted()) return;
    var token = ++state.metaSeq;
    state.metadataLoading = true;
    state.metadataError = null;
    state.historyError = null;
    state.metadata = null;
    state.history = [];
    renderInspector();

    var results = await Promise.all([
      call('metadataGet', bookId).then(function (v) { return { v: v }; }, function (e) { return { e: e }; }),
      call('metadataHistory', bookId).then(function (v) { return { v: v }; }, function (e) { return { e: e }; })
    ]);
    if (token !== state.metaSeq || !isMounted() || String(state.selectedBookId) !== String(bookId)) return;

    if (results[0].e) state.metadataError = results[0].e;
    else {
      state.metadataError = null;
      state.metadata = normalizeMetadata(results[0].v, bookId);
      if (!state.metadata) state.metadataError = new Error('metadataGet() returned no metadata.');
    }
    if (results[1].e) state.historyError = results[1].e;
    else {
      state.historyError = null;
      state.history = normalizeHistory(results[1].v);
    }
    state.metadataBookId = bookId;
    state.metadataLoading = false;
    renderInspector();
    renderOverview();
  }

  /* --------------------------------------------------------------- actions */

  async function runAction(label, fn) {
    setLive(label + '…', 'info');
    try {
      var result = await fn();
      var jobId = result && typeof result === 'object' ? (result.jobId != null ? result.jobId : result.id) : null;
      setLive(label + ' started' + (jobId != null ? ' (job #' + jobId + ').' : '.'), 'info');
      await loadAll({ quiet: true });
      return result;
    } catch (err) {
      notify(label + ' failed: ' + errorMessage(err), 'error');
      return null;
    }
  }

  async function jobAction(action, id) {
    var key = action + ':' + id;
    if (state.busyJobs.has(key)) return;
    state.busyJobs.add(key);
    renderJobs();
    var method = {
      'job-pause': 'jobsPause', 'job-resume': 'jobsResume',
      'job-cancel': 'jobsCancel', 'job-retry': 'jobsRetry'
    }[action];
    try {
      await call(method, id);
      setLive(statusWord(action.replace('job-', '')) + ' job #' + id + '.', 'info');
      await loadAll({ quiet: true });
    } catch (err) {
      notify('Job action failed: ' + errorMessage(err), 'error');
    } finally {
      state.busyJobs.delete(key);
      if (isMounted()) renderJobs();
    }
  }

  async function submitCorrection(form) {
    if (!form || state.correctionBusy) return;
    var bookId = state.selectedBookId;
    var fieldNode = findRegionChild(form, 'field');
    var valueNode = findRegionChild(form, 'value');
    if (!fieldNode || !valueNode || bookId == null) return;
    var field = fieldNode.value;
    if (!field) { setLive('Choose a field to correct.', 'error'); return; }
    var patch = {};
    patch[field] = valueNode.value;
    state.correctionBusy = true;
    setLive('Saving correction…', 'info');
    var saveButton = form.querySelector('button[type="submit"]');
    if (saveButton) saveButton.disabled = true;
    try {
      await call('metadataCorrect', bookId, patch);
      setLive('Correction saved for ' + humanize(field) + '.', 'info');
      state.correctionField = field;
      await loadMetadata(bookId);
    } catch (err) {
      notify('Correction failed: ' + errorMessage(err), 'error');
    } finally {
      state.correctionBusy = false;
      if (isMounted()) renderInspector();
    }
  }

  function scheduleRefresh() {
    if (state.refreshTimer) clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(function () {
      state.refreshTimer = null;
      loadAll({ quiet: true });
    }, 180);
  }

  function extractJobPayload(payload) {
    if (!payload || typeof payload !== 'object') return null;
    if (payload.job) return payload;
    if (payload.payload && payload.payload.job) return payload.payload;
    if (payload.name === JOB_EVENT || payload.event === JOB_EVENT || payload.channel === JOB_EVENT) {
      return payload.payload && typeof payload.payload === 'object' ? payload.payload : payload;
    }
    return null;
  }

  function handleJobEvent(payload) {
    if (!isMounted()) return;
    var data = extractJobPayload(payload);
    if (data && data.job) {
      var job = normalizeOneJob(data.job);
      if (job && job.id != null) {
        var found = false;
        for (var i = 0; i < state.jobs.length; i += 1) {
          if (String(state.jobs[i].id) === String(job.id)) {
            state.jobs[i] = Object.assign({}, state.jobs[i], job);
            found = true;
            break;
          }
        }
        if (!found) state.jobs.unshift(job);
        renderJobs();
        renderOverview();
        if (job.status === 'done' && job.documentId != null &&
            String(job.documentId) === String(state.selectedBookId)) {
          loadMetadata(job.documentId);
        }
      }
    }
    scheduleRefresh();
  }

  function subscribe() {
    unsubscribe();
    var api = getApi();
    if (!api || typeof api.onEvent !== 'function') return;
    var off = null;
    try {
      var first = api.onEvent(JOB_EVENT, handleJobEvent);
      if (typeof first === 'function') off = first;
    } catch (_) { /* fall through to the one-argument bridge shape */ }
    if (!off) {
      try {
        var second = api.onEvent(handleJobEvent);
        if (typeof second === 'function') off = second;
      } catch (_) { /* fall through to an explicit remover */ }
    }
    if (!off) {
      var removers = ['offEvent', 'removeEvent', 'removeListener', 'off'];
      for (var i = 0; i < removers.length; i += 1) {
        if (typeof api[removers[i]] === 'function') {
          (function (name) {
            off = function () { try { api[name](handleJobEvent); } catch (_) {} };
          })(removers[i]);
          break;
        }
      }
    }
    state.unsubscribe = typeof off === 'function' ? off : null;
  }

  function unsubscribe() {
    if (state.unsubscribe) {
      try { state.unsubscribe(); } catch (_) {}
      state.unsubscribe = null;
    }
    if (state.refreshTimer) {
      clearTimeout(state.refreshTimer);
      state.refreshTimer = null;
    }
  }

  /* ---------------------------------------------------------- event wiring */

  function handleClick(event) {
    if (!event.target || typeof event.target.closest !== 'function') return;
    var node = event.target.closest('[data-action]');
    if (!node || !state.root || !state.root.contains(node)) return;
    var action = node.getAttribute('data-action');
    var id = node.getAttribute('data-id');

    if (action === 'scan-one') {
      if (state.singleBookId == null) { setLive('Select a document to scan.', 'error'); return; }
      runAction('Scan', function () { return call('scan', state.singleBookId, scanOptions()); });
    } else if (action === 'scan-all') {
      if (!state.books.length) { setLive('No documents to scan.', 'error'); return; }
      runAction('Batch scan', function () {
        return call('scanBatch', state.books.map(function (b) { return b.id; }), scanOptions());
      });
    } else if (action === 'scan-batch') {
      var ids = Array.from(state.batchSelection);
      if (!ids.length) { setLive('Select at least one document.', 'error'); return; }
      runAction('Batch scan', function () { return call('scanBatch', ids, scanOptions()); });
    } else if (action === 'batch-clear') {
      state.batchSelection.clear();
      renderScanControls();
    } else if (action === 'job-pause' || action === 'job-resume' || action === 'job-cancel' || action === 'job-retry') {
      if (id != null) jobAction(action, id);
    } else if (action === 'gemini-profile-selected') {
      if (state.singleBookId == null) { setLive('Select a document to profile.', 'error'); return; }
      state.selectedBookId = state.singleBookId;
      state.selectionTouched = true;
      void runGeminiProfile(state.singleBookId);
    } else if (action === 'gemini-profile-inspected') {
      if (state.selectedBookId == null) { setLive('Select a document to analyze.', 'error'); return; }
      void runGeminiProfile(state.selectedBookId);
    } else if (action === 'refresh') {
      loadAll();
    } else if (action === 'retry-status' || action === 'retry-jobs' || action === 'load-metadata' || action === 'retry-metadata' || action === 'retry-history') {
      if (action === 'load-metadata' || action === 'retry-metadata') {
        if (state.selectedBookId != null) loadMetadata(state.selectedBookId);
      } else if (action === 'retry-history') {
        if (state.selectedBookId != null) loadMetadata(state.selectedBookId);
      } else {
        loadAll();
      }
    }
  }

  function handleChange(event) {
    var node = event.target;
    if (!node || typeof node.getAttribute !== 'function') return;
    var action = node.getAttribute('data-action');
    if (action === 'select-book') {
      state.singleBookId = node.value;
    } else if (action === 'select-inspector') {
      state.selectedBookId = node.value;
      state.selectionTouched = true;
      state.correctionField = null;
      state.metadataBookId = null;
      loadMetadata(state.selectedBookId);
    } else if (action === 'network-toggle') {
      state.networkOptIn = node.checked === true;
      node.setAttribute('aria-checked', state.networkOptIn ? 'true' : 'false');
      setLive(state.networkOptIn ? 'Network lookups enabled for new scans.' : 'Network lookups disabled for new scans.', 'info');
      renderOverview();
    } else if (action === 'batch-item') {
      var id = node.getAttribute('data-id');
      if (node.checked) state.batchSelection.add(id);
      else state.batchSelection.delete(id);
      renderScanControls();
    } else if (action === 'correction-field') {
      var valueNode = findRegionChild(regions.inspector, 'value');
      if (!valueNode || !state.metadata) return;
      state.correctionField = node.value;
      var value = '';
      state.metadata.fields.forEach(function (f) { if (f.key === node.value) value = f.value; });
      valueNode.value = value;
    }
  }

  function handleToggle(event) {
    var node = event.target;
    if (!node || node.tagName !== 'DETAILS') return;
    state.batchOpen = node.open === true;
  }

  function handleSubmit(event) {
    var form = event.target;
    if (!form || form.getAttribute('data-form') !== 'correction') return;
    event.preventDefault();
    submitCorrection(form);
  }

  /* ----------------------------------------------------------- panel hooks */

  function buildSkeleton(container) {
    state.root = h('div', { class: 'bi-scanner', 'aria-label': 'Book scanner' }, [
      h('div', { class: 'bi-scanner-head' }, [
        h('div', {}, [
          h('h2', { class: 'bi-section-title', text: 'Scanner' }),
          h('p', {
            class: 'bi-scanner-lede bi-muted',
            text: 'Scan your library and inspect what was extracted, with provenance for every field.'
          })
        ]),
        h('button', {
          type: 'button', class: 'bi-btn', 'data-action': 'refresh',
          'data-focus': 'refresh-all', 'aria-label': 'Refresh scanner data', text: 'Refresh'
        })
      ]),
      h('div', { class: 'bi-grid bi-scanner-stats', 'data-region': 'overview', role: 'group', 'aria-label': 'Scanner overview' }),
      h('div', { class: 'bi-scanner-layout' }, [
        h('section', { class: 'bi-card bi-scanner-section', 'aria-labelledby': 'bi-scanner-scan-title' }, [
          h('h3', { id: 'bi-scanner-scan-title', class: 'bi-scanner-section-title', text: 'Library scan' }),
          h('div', { class: 'bi-scanner-controls', 'data-region': 'scan' })
        ]),
        h('section', { class: 'bi-card bi-scanner-section', 'aria-labelledby': 'bi-scanner-jobs-title' }, [
          h('h3', { id: 'bi-scanner-jobs-title', class: 'bi-scanner-section-title', text: 'Scan progress' }),
          h('div', { class: 'bi-scroll', 'data-region': 'jobs' })
        ])
      ]),
      h('section', { class: 'bi-card bi-scanner-inspector', 'aria-labelledby': 'bi-scanner-inspect-title' }, [
        h('h3', { id: 'bi-scanner-inspect-title', class: 'bi-scanner-section-title', text: 'Metadata inspector' }),
        h('div', { class: 'bi-scanner-controls', 'data-region': 'inspector-controls' }),
        h('div', { 'data-region': 'gemini-profile' }),
        h('div', { 'data-region': 'metadata' }),
        h('div', { class: 'bi-scanner-history-wrap', 'data-region': 'history' })
      ]),
      h('p', { class: 'bi-scanner-live', 'data-region': 'live', role: 'status', 'aria-live': 'polite' })
    ]);

    regions.overview = state.root.querySelector('[data-region="overview"]');
    regions.scan = state.root.querySelector('[data-region="scan"]');
    regions.jobs = state.root.querySelector('[data-region="jobs"]');
    regions.inspectorControls = state.root.querySelector('[data-region="inspector-controls"]');
    regions.geminiProfile = state.root.querySelector('[data-region="gemini-profile"]');
    regions.inspector = state.root.querySelector('.bi-scanner-inspector');
    regions.metadata = state.root.querySelector('[data-region="metadata"]');
    regions.history = state.root.querySelector('[data-region="history"]');
    regions.live = state.root.querySelector('[data-region="live"]');

    state.root.addEventListener('click', handleClick);
    state.root.addEventListener('change', handleChange);
    state.root.addEventListener('toggle', handleToggle, true);
    state.root.addEventListener('submit', handleSubmit);
    container.appendChild(state.root);
  }

  function render(container, ctx) {
    state.container = container;
    state.ctx = ctx || {};
    state.disposed = false;
    state.active = true;
    buildSkeleton(container);
    subscribe();
    loadAll();
  }

  function activate() {
    state.active = true;
    if (!isMounted()) return;
    subscribe();
    if (!state.status || state.seq === 0) loadAll();
  }

  function deactivate() {
    state.active = false;
    unsubscribe();
    state.seq += 1;
    state.metaSeq += 1;
    state.busyJobs.clear();
    state.correctionBusy = false;
    state.container = null;
    state.root = null;
    regions = {};
  }

  var panel = { id: 'scanner', title: 'Scanner', order: 1, icon: 'S', render: render, activate: activate, deactivate: deactivate };

  if (BOOKINTEL && typeof BOOKINTEL.registerPanel === 'function') {
    window.BookIntel.registerPanel(panel);
  } else {
    var tryRegister = function () {
      var api = (typeof window !== 'undefined' && window.BookIntel) || null;
      if (api && typeof api.registerPanel === 'function') api.registerPanel(panel);
    };
    document.addEventListener('DOMContentLoaded', tryRegister, { once: true });
    document.addEventListener('bookintel:ready', tryRegister, { once: true });
  }
})();
