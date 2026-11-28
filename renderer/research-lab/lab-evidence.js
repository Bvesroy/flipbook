/* ============================================================================
   Research Lab — evidence panel.

   This panel is the boundary between retrieved facts and written analysis.
   Every card is built from a real `lab_evidence` row: a verbatim quote is shown
   only in a clearly tagged `rl-evidence__quote` block, and any model-written
   text is shown only in a separately tagged analysis block. An empty result
   renders a sentence — never a sample citation, never a fabricated author.

   Renderer has no Node access. Document navigation goes through the preload
   bridge `window.flipbook.lab.openDocument(documentId, location)`. Helpers are
   taken from `window.LabCore` when present, with local fallbacks so the panel
   stays renderable in a bare DOM harness during a parallel build.

   Global published:
     window.LabEvidence = { mount, render, openLocation, dispose }
   ========================================================================== */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LabEvidence = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var KIND_LABEL = {
    passage: 'Passage', metadata: 'Metadata', abstract: 'Abstract',
    claim: 'Claim', observation: 'Observation'
  };
  var SOURCE_LABEL = {
    library: 'Library', external: 'External', notebook: 'Notebook',
    graph: 'Knowledge graph'
  };
  var EMPTY_MESSAGE = 'No verified evidence was retrieved';

  var state = {
    host: null,
    all: [],
    query: '',
    kind: 'all',
    source: 'all',
    sessionId: null,
    notice: null,
    listHost: null,
    searchInput: null,
    kindSelect: null,
    sourceSelect: null
  };

  /* ------------------------------------------------------------- helpers -- */

  function core() {
    return (typeof window !== 'undefined' && window.LabCore) || {};
  }

  function bridge() {
    return (typeof window !== 'undefined' && window.flipbook && window.flipbook.lab) || null;
  }

  function el(tag, className, text) {
    var C = core();
    if (typeof C.el === 'function') {
      try {
        var made = C.el(tag, className, text);
        if (made && typeof made.appendChild === 'function') return made;
      } catch (_) { /* fall back to local DOM construction */ }
    }
    var node = document.createElement(tag);
    if (className) node.className = String(className);
    if (text != null && text !== '') node.textContent = String(text);
    return node;
  }

  function clear(host) {
    if (!host) return;
    var C = core();
    if (typeof C.clear === 'function') {
      try { C.clear(host); return; } catch (_) { /* fall back */ }
    }
    while (host.firstChild) host.removeChild(host.firstChild);
  }

  function escapeHtml(value) {
    var text = value == null ? '' : String(value);
    var C = core();
    if (typeof C.escapeHtml === 'function') {
      try { return String(C.escapeHtml(text)); } catch (_) { /* fall back */ }
    }
    var map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return text.replace(/[&<>"']/g, function (ch) { return map[ch]; });
  }

  /** Normalize the {ok,data,code,message} envelope through LabCore.unwrap. */
  function unwrap(result) {
    var C = core();
    if (typeof C.unwrap === 'function') {
      try {
        var value = C.unwrap(result);
        if (value && typeof value === 'object' && typeof value.ok === 'boolean') {
          return value.ok
            ? { ok: true, data: value.data }
            : { ok: false, error: value.message || value.code || 'Request failed.' };
        }
        return { ok: true, data: value };
      } catch (err) {
        if (result && result.ok === true) return { ok: true, data: result.data };
        return {
          ok: false,
          error: (err && err.message ? String(err.message) : '') ||
            (result && (result.message || result.code)) || 'Request failed.'
        };
      }
    }
    if (!result || typeof result !== 'object') {
      return { ok: false, error: 'No response from Research Lab.' };
    }
    if (typeof result.ok === 'boolean') {
      return result.ok
        ? { ok: true, data: result.data }
        : { ok: false, error: result.message || result.code || 'Request failed.' };
    }
    return { ok: true, data: result };
  }

  function short(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function prettify(value) {
    var text = short(value);
    if (!text) return '';
    return text.charAt(0).toUpperCase() + text.slice(1).replace(/-/g, ' ');
  }

  function kindLabel(kind) {
    var key = short(kind).toLowerCase();
    return KIND_LABEL[key] || prettify(key) || 'Unknown kind';
  }

  function sourceLabel(source) {
    var key = short(source).toLowerCase();
    return SOURCE_LABEL[key] || prettify(key) || 'Unknown source';
  }

  function confidenceInfo(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) return { level: 'not reported', score: null };
    var clamped = Math.max(0, Math.min(1, n));
    return {
      level: clamped >= 0.75 ? 'high' : clamped >= 0.4 ? 'medium' : 'low',
      score: Math.round(clamped * 100) / 100
    };
  }

  function setNotice(text, isError) {
    state.notice = text ? { text: String(text), error: !!isError } : null;
    if (!state.host) return;
    var node = state.host.querySelector('.rl-evidence__notice');
    if (!node) return;
    clear(node);
    node.className = 'rl-evidence__notice' + (state.notice && state.notice.error ? ' rl-evidence__notice--error' : '');
    if (state.notice) node.appendChild(el('span', 'rl-evidence__notice-text', state.notice.text));
  }

  function locationObject(item) {
    var data = item || {};
    if (data.location && typeof data.location === 'object' && !Array.isArray(data.location)) {
      return data.location;
    }
    var loc = {};
    if (data.documentId != null) loc.documentId = data.documentId;
    if (data.page != null) loc.page = data.page;
    if (data.chapter != null) loc.chapter = data.chapter;
    if (data.url != null) loc.url = data.url;
    return Object.keys(loc).length ? loc : null;
  }

  function locationText(item) {
    var data = item || {};
    var loc = locationObject(data) || {};
    var parts = [];
    if (short(loc.chapter)) parts.push('Chapter: ' + short(loc.chapter));
    // 0 is a real page number; null/undefined/' ' are absence.
    if (loc.page != null && short(loc.page)) parts.push('Page: ' + short(loc.page));
    if (short(loc.url)) parts.push(short(loc.url));
    if (short(data.doi)) parts.push('DOI: ' + short(data.doi));
    if (short(data.identifier)) parts.push('ID: ' + short(data.identifier));
    return parts.join(' · ') || 'No location was reported for this record';
  }

  function haystack(item) {
    var data = item || {};
    var loc = locationObject(data) || {};
    return [
      data.title, data.authors, data.year, data.doi, data.identifier, data.url,
      data.quote, data.abstract, data.analysis, data.kind, data.sourceType,
      data.id, data.key, loc.page, loc.chapter
    ].map(function (part) { return short(part); }).join(' ').toLowerCase();
  }

  function matchesFilters(item) {
    if (state.kind !== 'all' && short(item && item.kind).toLowerCase() !== state.kind) return false;
    if (state.source !== 'all' && short(item && item.sourceType).toLowerCase() !== state.source) return false;
    var needle = state.query.trim().toLowerCase();
    if (!needle) return true;
    var terms = needle.split(/\s+/).filter(Boolean);
    var text = haystack(item);
    for (var i = 0; i < terms.length; i++) {
      if (text.indexOf(terms[i]) === -1) return false;
    }
    return true;
  }

  /* ------------------------------------------------------------ IPC call -- */

  function openLocation(documentId, location) {
    var lab = bridge();
    if (!lab || typeof lab.openDocument !== 'function') {
      var unavailable = {
        ok: false,
        code: 'unavailable',
        error: 'Document navigation is unavailable in this build.'
      };
      setNotice(unavailable.error, true);
      return Promise.resolve(unavailable);
    }
    if (documentId == null || String(documentId) === '') {
      var missing = { ok: false, code: 'no-document', error: 'This evidence has no document to open.' };
      setNotice(missing.error, true);
      return Promise.resolve(missing);
    }
    try {
      return Promise.resolve(lab.openDocument(documentId, location || null)).then(function (result) {
        var normalized = unwrap(result);
        if (!normalized.ok) setNotice(normalized.error, true);
        return normalized;
      });
    } catch (err) {
      var failed = {
        ok: false,
        code: 'internal',
        error: (err && err.message ? String(err.message) : 'Document navigation failed.')
      };
      setNotice(failed.error, true);
      return Promise.resolve(failed);
    }
  }

  /* ------------------------------------------------------------ rendering -- */

  function legend() {
    var box = el('div', 'rl-evidence__legend');
    var fact = el('span', 'rl-evidence__legend-item rl-evidence__legend-fact');
    fact.appendChild(el('span', 'rl-evidence__legend-swatch', ''));
    fact.appendChild(el('span', 'rl-evidence__legend-text', 'Retrieved source text — verbatim'));
    var hypothesis = el('span', 'rl-evidence__legend-item rl-evidence__legend-hypothesis');
    hypothesis.appendChild(el('span', 'rl-evidence__legend-swatch', ''));
    hypothesis.appendChild(el('span', 'rl-evidence__legend-text', 'Model-written analysis — not verified evidence'));
    box.appendChild(fact);
    box.appendChild(hypothesis);
    return box;
  }

  function evidenceCard(item) {
    var data = item || {};
    var kind = short(data.kind).toLowerCase();
    var source = short(data.sourceType).toLowerCase();
    var card = el('article', 'rl-evidence__card');
    card.setAttribute('data-evidence-id', data.id || '');
    card.setAttribute('data-kind', kind);
    card.setAttribute('data-source', source);

    var badges = el('div', 'rl-evidence__badges');
    var kindBadge = el('span', 'rl-evidence__badge rl-evidence__badge--kind', kindLabel(kind));
    kindBadge.setAttribute('data-kind', kind);
    var sourceBadge = el('span', 'rl-evidence__badge rl-evidence__badge--source', sourceLabel(source));
    sourceBadge.setAttribute('data-source', source);
    badges.appendChild(kindBadge);
    badges.appendChild(sourceBadge);
    var citationId = short(data.id) || short(data.key);
    var citation = el('span', 'rl-evidence__citation-id',
      citationId ? 'Citation id: ' + citationId : 'Citation id: not reported');
    if (citationId) citation.setAttribute('data-citation-id', citationId);
    badges.appendChild(citation);
    card.appendChild(badges);

    card.appendChild(el('h3', 'rl-evidence__doc-title', short(data.title) || 'Untitled record'));

    var bylineParts = [];
    if (short(data.authors)) bylineParts.push(short(data.authors));
    var year = short(data.year); // guards the Number(null) === 0 trap
    if (year) bylineParts.push(year);
    card.appendChild(el('p', 'rl-evidence__byline',
      bylineParts.length ? bylineParts.join(' · ') : 'Authors and year not reported'));

    if (short(data.quote)) {
      var factBlock = el('div', 'rl-evidence__fact');
      var quote = el('blockquote', 'rl-evidence__quote', '');
      // Escaped assignment keeps the quote verbatim while refusing markup.
      quote.innerHTML = escapeHtml(data.quote);
      factBlock.appendChild(quote);
      factBlock.appendChild(el('p', 'rl-evidence__fact-label', 'Verbatim retrieved text'));
      card.appendChild(factBlock);
    }

    if (short(data.abstract)) {
      var abstractBlock = el('div', 'rl-evidence__abstract-block');
      abstractBlock.appendChild(el('span', 'rl-evidence__field-label', 'Source abstract'));
      var abstractText = el('p', 'rl-evidence__abstract', '');
      abstractText.innerHTML = escapeHtml(data.abstract);
      abstractBlock.appendChild(abstractText);
      card.appendChild(abstractBlock);
    }

    if (short(data.analysis)) {
      var analysisBlock = el('div', 'rl-evidence__analysis');
      analysisBlock.appendChild(el('span', 'rl-evidence__analysis-tag',
        'Analysis — model-written, not verified evidence'));
      var analysisText = el('p', 'rl-evidence__analysis-text', '');
      analysisText.innerHTML = escapeHtml(data.analysis);
      analysisBlock.appendChild(analysisText);
      card.appendChild(analysisBlock);
    }

    var location = el('div', 'rl-evidence__location');
    location.appendChild(el('span', 'rl-evidence__field-label', 'Location'));
    location.appendChild(el('span', 'rl-evidence__location-value', locationText(data)));
    if (data.documentId != null && String(data.documentId) !== '') {
      var open = el('button', 'rl-evidence__open', 'Open in document');
      open.setAttribute('type', 'button');
      open.addEventListener('click', function () {
        void openLocation(data.documentId, locationObject(data));
      });
      location.appendChild(open);
    }
    card.appendChild(location);

    var confidence = confidenceInfo(data.confidence);
    var conf = el('div', 'rl-evidence__confidence');
    conf.setAttribute('data-confidence', confidence.level);
    conf.appendChild(el('span', 'rl-evidence__field-label', 'Confidence'));
    conf.appendChild(el('span', 'rl-evidence__confidence-value',
      confidence.score == null
        ? 'not reported'
        : confidence.level + ' (' + confidence.score.toFixed(2) + ')'));
    card.appendChild(conf);

    var metaBits = [];
    if (short(data.doi)) metaBits.push('DOI ' + short(data.doi));
    if (short(data.url)) metaBits.push(short(data.url));
    if (Number.isFinite(Number(data.score)) && data.score != null) {
      metaBits.push('Retrieval score ' + Number(data.score).toFixed(2));
    }
    if (metaBits.length) {
      var meta = el('p', 'rl-evidence__meta', metaBits.join(' · '));
      card.appendChild(meta);
    }
    return card;
  }

  function emptyState() {
    var box = el('div', 'rl-evidence__empty');
    box.appendChild(el('p', 'rl-evidence__empty-title', EMPTY_MESSAGE));
    box.appendChild(el('p', 'rl-evidence__empty-detail',
      'Nothing was retrieved for this session. No example or placeholder citations are shown here.'));
    return box;
  }

  function filteredEmpty() {
    var box = el('div', 'rl-evidence__filtered-empty');
    box.appendChild(el('p', 'rl-evidence__filtered-empty-text',
      'No evidence matches these filters.'));
    var reset = el('button', 'rl-evidence__btn rl-evidence__btn--reset', 'Clear filters');
    reset.setAttribute('type', 'button');
    reset.addEventListener('click', function () { resetFilters(); });
    box.appendChild(reset);
    return box;
  }

  function updateCount(shown, total) {
    if (!state.host) return;
    var node = state.host.querySelector('.rl-evidence__count');
    if (!node) return;
    clear(node);
    node.appendChild(el('span', 'rl-evidence__count-text',
      'Showing ' + shown + ' of ' + total + ' evidence items'));
  }

  function renderList() {
    if (!state.listHost) return;
    clear(state.listHost);
    if (!state.all.length) {
      updateCount(0, 0);
      state.listHost.appendChild(emptyState());
      return;
    }
    var shown = state.all.filter(matchesFilters);
    updateCount(shown.length, state.all.length);
    if (!shown.length) {
      state.listHost.appendChild(filteredEmpty());
      return;
    }
    for (var i = 0; i < shown.length; i++) {
      state.listHost.appendChild(evidenceCard(shown[i]));
    }
  }

  function resetFilters() {
    state.query = '';
    state.kind = 'all';
    state.source = 'all';
    if (state.searchInput) state.searchInput.value = '';
    if (state.kindSelect) state.kindSelect.value = 'all';
    if (state.sourceSelect) state.sourceSelect.value = 'all';
    renderList();
    if (state.searchInput && typeof state.searchInput.focus === 'function') {
      try { state.searchInput.focus(); } catch (_) { /* harness without focus */ }
    }
  }

  function selectFilter(labelText, className, options, selected, onChange) {
    var wrapper = el('label', 'rl-evidence__filter');
    wrapper.appendChild(el('span', 'rl-evidence__filter-label', labelText));
    var select = el('select', className);
    for (var i = 0; i < options.length; i++) {
      var option = el('option', '', options[i].label);
      option.setAttribute('value', options[i].value);
      if (options[i].value === selected) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', function () {
      onChange(select.value);
      renderList();
    });
    wrapper.appendChild(select);
    return { wrapper: wrapper, select: select };
  }

  function filters(items) {
    var row = el('div', 'rl-evidence__filters');

    var searchWrapper = el('label', 'rl-evidence__filter rl-evidence__filter--search');
    searchWrapper.appendChild(el('span', 'rl-evidence__filter-label', 'Search evidence'));
    var input = el('input', 'rl-evidence__search');
    input.setAttribute('type', 'search');
    input.setAttribute('placeholder', 'Title, author, quote, DOI, location');
    input.value = state.query;
    input.addEventListener('input', function () {
      state.query = input.value || '';
      renderList();
    });
    searchWrapper.appendChild(input);
    state.searchInput = input;
    row.appendChild(searchWrapper);

    var kinds = ['all'];
    var sources = ['all'];
    for (var i = 0; i < items.length; i++) {
      var kind = short(items[i] && items[i].kind).toLowerCase();
      var source = short(items[i] && items[i].sourceType).toLowerCase();
      if (kind && kinds.indexOf(kind) === -1) kinds.push(kind);
      if (source && sources.indexOf(source) === -1) sources.push(source);
    }
    kinds.sort();
    sources.sort();

    var kindOptions = kinds.map(function (value) {
      return { value: value, label: value === 'all' ? 'All kinds' : kindLabel(value) };
    });
    var kindFilter = selectFilter('Kind', 'rl-evidence__kind-filter', kindOptions, state.kind, function (value) {
      state.kind = value;
    });
    state.kindSelect = kindFilter.select;
    row.appendChild(kindFilter.wrapper);

    var sourceOptions = sources.map(function (value) {
      return { value: value, label: value === 'all' ? 'All sources' : sourceLabel(value) };
    });
    var sourceFilter = selectFilter('Source', 'rl-evidence__source-filter', sourceOptions, state.source, function (value) {
      state.source = value;
    });
    state.sourceSelect = sourceFilter.select;
    row.appendChild(sourceFilter.wrapper);

    var clear = el('button', 'rl-evidence__btn rl-evidence__btn--clear', 'Clear filters');
    clear.setAttribute('type', 'button');
    clear.addEventListener('click', function () { resetFilters(); });
    row.appendChild(clear);
    return row;
  }

  /* ------------------------------------------------------------ public API -- */

  function render(evidence, opts) {
    var options = opts || {};
    if (typeof options.query === 'string') state.query = options.query;
    if (options.kind != null) state.kind = String(options.kind);
    if (options.source != null) state.source = String(options.source);
    if (options.sessionId != null) state.sessionId = String(options.sessionId);

    var incoming = evidence;
    if (incoming && typeof incoming === 'object' && !Array.isArray(incoming) && typeof incoming.ok === 'boolean') {
      var normalized = unwrap(incoming);
      incoming = normalized.ok && Array.isArray(normalized.data) ? normalized.data : [];
      if (!normalized.ok) state.notice = { text: normalized.error, error: true };
    }
    state.all = Array.isArray(incoming) ? incoming.slice() : [];

    // Drop a filter value that no longer exists in the new result set.
    var kinds = state.all.map(function (item) { return short(item && item.kind).toLowerCase(); });
    var sources = state.all.map(function (item) { return short(item && item.sourceType).toLowerCase(); });
    if (state.kind !== 'all' && kinds.indexOf(state.kind) === -1) state.kind = 'all';
    if (state.source !== 'all' && sources.indexOf(state.source) === -1) state.source = 'all';

    if (!state.host) return api;
    clear(state.host);

    var rootBox = el('div', 'rl-evidence');
    var header = el('header', 'rl-evidence__header');
    header.appendChild(el('h2', 'rl-evidence__heading', 'Evidence'));
    header.appendChild(el('p', 'rl-evidence__intro',
      'Only text actually retrieved from a source appears as evidence. Model-written text is labelled as analysis.'));
    header.appendChild(legend());
    rootBox.appendChild(header);

    rootBox.appendChild(filters(state.all));

    var count = el('div', 'rl-evidence__count', '');
    rootBox.appendChild(count);
    var notice = el('div', 'rl-evidence__notice', '');
    if (state.notice) {
      notice.className = 'rl-evidence__notice' + (state.notice.error ? ' rl-evidence__notice--error' : '');
      notice.appendChild(el('span', 'rl-evidence__notice-text', state.notice.text));
    }
    rootBox.appendChild(notice);

    var list = el('div', 'rl-evidence__list');
    rootBox.appendChild(list);
    state.listHost = list;
    state.host.appendChild(rootBox);
    renderList();
    return api;
  }

  function mount(host) {
    if (!host) return api;
    state.host = host;
    render(state.all, {});
    return api;
  }

  function dispose() {
    state.all = [];
    state.query = '';
    state.kind = 'all';
    state.source = 'all';
    state.sessionId = null;
    state.notice = null;
    state.listHost = null;
    state.searchInput = null;
    state.kindSelect = null;
    state.sourceSelect = null;
    if (state.host) clear(state.host);
    state.host = null;
  }

  var api = { mount: mount, render: render, openLocation: openLocation, dispose: dispose };
  return api;
});
