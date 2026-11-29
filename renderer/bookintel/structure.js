/* Batch 4 — Book Intelligence / Feature 34: Chapters (structure) panel.
 * Additive renderer panel. All display strings live in STRINGS so a future
 * locale pass only has to translate that object; numbers and dates are
 * formatted through Intl with the host locale (no hardcoded separators).
 * Owned files: renderer/bookintel/structure.js + structure.css only.
 */
(function () {
  'use strict';

  const STRINGS = Object.freeze({
    // Panel identity (contract: id 'structure', title 'Chapters', order 4, icon 'C')
    panelTitle: 'Chapters',
    panelIcon: 'C',

    subtitle: 'Navigate the table of contents, search inside a chapter, and rebuild the outline.',
    loading: 'Loading structure…',
    bookSelectLabel: 'Book',
    bookSelectPlaceholder: 'Select a book',
    bookCurrent: 'Book {id}',
    refresh: 'Refresh',
    rebuild: 'Rebuild structure',
    expandAll: 'Expand all',
    collapseAll: 'Collapse all',
    filterLabel: 'Show kind',
    kindAll: 'All kinds',
    kindChapter: 'Chapter',
    kindSection: 'Section',
    kindSubsection: 'Subsection',
    kindAppendix: 'Appendix',
    kindReferences: 'References',
    kindFrontmatter: 'Front matter',
    kindParagraph: 'Paragraph',
    kindOther: 'Other',
    searchLabel: 'Search chapters',
    searchPlaceholder: 'Search titles and chapter text…',
    searchButton: 'Search',
    searchClear: 'Clear search',
    searching: 'Searching…',
    searchScope: 'Scope: {title}',
    searchScopeAll: 'Scope: whole book',
    searchScopeNote: 'Results are limited to the selected chapter. Click “whole book” to clear the scope.',
    noHits: 'No matches for “{query}”.',
    hitsCount: '{count} matches',
    hitsCountOne: '{count} match',
    treeLabel: 'Chapter tree',
    chapterCount: '{count} nodes',
    chapterCountOne: '{count} node',
    treeEmptyKind: 'No nodes of this kind. Choose “All kinds”.',

    pageSingle: 'p. {page}',
    pageRange: 'pp. {start}–{end}',
    pageUnknown: 'page unknown',
    pageRef: 'Page reference: {page}',
    navUnavailable: 'No page navigator is available — open page {page} in the reader.',

    confidenceLabel: 'Confidence {value}',
    confHigh: 'High confidence',
    confMedium: 'Medium confidence',
    confLow: 'Low confidence',

    summaryLabel: 'Summary',
    noSummary: 'No summary has been extracted for this node yet. Rebuild the structure to generate one.',
    conceptsLabel: 'Concepts',
    noConcepts: 'No concepts recorded.',
    conceptHint: 'Click a concept to search for it.',
    noSelection: 'Select a chapter in the tree to see its summary and concepts.',
    detailTitle: 'Chapter details',
    hitsTitle: 'Search results',

    jobLabel: 'Structure rebuild progress',
    jobStatus: 'Status: {status}',
    jobUpdated: 'Updated {date}',
    jobQueued: 'Queued',
    jobRunning: 'Running',
    jobProgress: 'In progress',
    jobDone: 'Done',
    jobFailed: 'Failed',
    jobCancelled: 'Cancelled',
    jobPaused: 'Paused',
    jobResumed: 'Resumed',
    jobRetrying: 'Retrying',
    jobUnknown: 'Working',
    jobIndeterminate: 'Working — no numeric progress reported yet.',

    rebuildStarted: 'Structure rebuild started.',
    rebuildDone: 'Structure rebuild finished. The chapter tree has been refreshed.',
    rebuildFailed: 'Structure rebuild failed: {message}',

    emptyTitle: 'No chapter structure yet',
    emptyNote: 'Rebuild the outline to extract chapters, sections and page ranges from this book.',
    emptyNoteScanned: 'Scanned books often have an unreliable or missing table of contents. The rebuild uses local text detection only; if the scan has no text layer there may be nothing to infer. Page numbers below are best-effort.',
    emptySelectBook: 'Open a book in the reader, or choose one above, to inspect its structure.',

    errorTitle: 'Structure could not be loaded',
    errorGeneric: 'Unknown structure error',
    errorNoApi: 'The Book Intelligence bridge is not available.',
    errorRetry: 'Try again',

    ariaExpand: 'Expand {title}',
    ariaCollapse: 'Collapse {title}',
    ariaTwisty: 'Toggle children'
  });

  const TERMINAL = new Set(['done', 'failed', 'cancelled', 'canceled', 'completed', 'error']);
  const KEY_KEYS = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Spacebar'];

  let numberFormatter = null;
  let dateFormatter = null;

  function fmtNumber(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value == null ? '' : value);
    try {
      if (!numberFormatter) numberFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
      return numberFormatter.format(n);
    } catch (_) {
      return String(n);
    }
  }

  function fmtDate(value) {
    if (!value) return '';
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    try {
      if (!dateFormatter) dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
      return dateFormatter.format(d);
    } catch (_) {
      return d.toISOString();
    }
  }

  function fmtPct(value) {
    const api = (typeof window !== 'undefined' && window.BookIntel && window.BookIntel.formatPct);
    if (typeof api === 'function') {
      try { return api(value); } catch (_) { /* fall through */ }
    }
    const n = Math.max(0, Math.min(1, Number(value) || 0));
    return `${Math.round(n * 100)}%`;
  }

  function tpl(str, vars) {
    return String(str == null ? '' : str).replace(/\{(\w+)\}/g, function (match, key) {
      return vars && vars[key] != null ? String(vars[key]) : match;
    });
  }

  function pick() {
    for (let i = 0; i < arguments.length; i += 1) {
      const v = arguments[i];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return null;
  }

  function num(value, fallback) {
    const n = Number(value);
    return value !== null && value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
  }

  function unwrap(res) {
    if (res && typeof res === 'object' && Object.prototype.hasOwnProperty.call(res, 'ok')) {
      if (!res.ok) {
        const err = res.error || {};
        throw new Error(err.message || STRINGS.errorGeneric);
      }
      return res.data;
    }
    return res;
  }

  function h(tag, attrs, children) {
    const node = document.createElement(tag);
    const a = attrs || {};
    for (const key of Object.keys(a)) {
      const v = a[key];
      if (v === null || v === undefined || v === false) continue;
      if (key === 'class') node.className = String(v);
      else if (key === 'text') node.textContent = String(v);
      else if (key === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (key.indexOf('on') === 0 && typeof v === 'function') node.addEventListener(key.slice(2), v);
      else node.setAttribute(key, String(v));
    }
    appendChildren(node, children);
    return node;
  }

  function appendChildren(node, children) {
    if (children === null || children === undefined) return;
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) { appendChildren(node, child); continue; }
      node.appendChild(typeof child === 'string' || typeof child === 'number'
        ? document.createTextNode(String(child)) : child);
    }
  }

  function clear(node) {
    if (node) node.innerHTML = '';
  }

  function safeKind(kind) {
    return String(kind == null ? '' : kind).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'other';
  }

  function kindLabel(kind) {
    const k = safeKind(kind);
    const key = 'kind' + k.replace(/(^|-)([a-z])/g, (_m, _p, c) => c.toUpperCase());
    return STRINGS[key] || STRINGS.kindOther;
  }

  function confClass(confidence) {
    const c = num(confidence, 0);
    return c >= 0.8 ? 'is-high' : (c >= 0.5 ? 'is-medium' : 'is-low');
  }

  function confWord(confidence) {
    const c = num(confidence, 0);
    return STRINGS[c >= 0.8 ? 'confHigh' : (c >= 0.5 ? 'confMedium' : 'confLow')];
  }

  function pageOf(raw) {
    return num(pick(raw && (raw.pageStart != null ? raw.pageStart : raw.page_start),
      raw && (raw.pageEnd != null ? raw.pageEnd : raw.page_end)), null);
  }

  function pageLabel(raw) {
    const start = num(pick(raw && raw.pageStart, raw && raw.page_start), null);
    const end = num(pick(raw && raw.pageEnd, raw && raw.page_end), null);
    if (start !== null && end !== null && end > start) {
      return tpl(STRINGS.pageRange, { start: fmtNumber(start), end: fmtNumber(end) });
    }
    const one = pick(start, end);
    if (one !== null) return tpl(STRINGS.pageSingle, { page: fmtNumber(one) });
    return STRINGS.pageUnknown;
  }

  function normalizeNode(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = pick(raw.id, raw.nodeId, raw.node_id);
    if (id === null) return null;
    const parentId = pick(raw.parentId, raw.parent_id);
    const concepts = Array.isArray(raw.concepts)
      ? raw.concepts
      : (Array.isArray(raw.concepts_json) ? raw.concepts_json : []);
    return {
      id: String(id),
      parentId: parentId === null ? null : String(parentId),
      kind: String(pick(raw.kind, 'chapter')),
      title: String(pick(raw.title, STRINGS.bookCurrent.replace('{id}', String(id)))),
      pageStart: num(pick(raw.pageStart, raw.page_start), null),
      pageEnd: num(pick(raw.pageEnd, raw.page_end), null),
      orderIndex: num(pick(raw.orderIndex, raw.order_index), 0),
      level: num(pick(raw.level), 1),
      confidence: num(pick(raw.confidence), 0),
      evidence: raw.evidence || raw.evidence_json || null,
      summary: String(pick(raw.summary, '')),
      concepts: concepts.map((c) => String(c)).filter(Boolean),
      children: []
    };
  }

  function buildTree(rawNodes) {
    const nodes = [];
    for (const raw of (Array.isArray(rawNodes) ? rawNodes : [])) {
      const node = normalizeNode(raw);
      if (node) nodes.push(node);
    }
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const roots = [];

    for (const node of nodes) {
      const parent = node.parentId ? byId.get(node.parentId) : null;
      let cyclic = false;
      let cursor = parent;
      const seen = new Set();
      while (cursor && !seen.has(cursor.id)) {
        if (cursor.id === node.id) { cyclic = true; break; }
        seen.add(cursor.id);
        cursor = cursor.parentId ? byId.get(cursor.parentId) : null;
      }
      if (parent && !cyclic) parent.children.push(node);
      else { node.parentId = null; roots.push(node); }
    }

    function sortRec(list) {
      list.sort((a, b) => (a.orderIndex - b.orderIndex) ||
        ((a.pageStart === null ? Infinity : a.pageStart) - (b.pageStart === null ? Infinity : b.pageStart)) ||
        String(a.title).localeCompare(String(b.title)));
      for (const child of list) sortRec(child.children);
    }
    sortRec(roots);

    function setLevels(list, depth, visited) {
      for (const node of list) {
        if (visited.has(node.id)) continue;
        visited.add(node.id);
        node.level = depth;
        setLevels(node.children, depth + 1, visited);
      }
    }
    setLevels(roots, 1, new Set());

    return { roots, byId, count: nodes.length };
  }

  function filterTree(roots, predicate) {
    const out = [];
    for (const node of roots) {
      const kids = filterTree(node.children, predicate);
      if (predicate(node) || kids.length) {
        out.push({ node: node, children: kids });
      }
    }
    return out;
  }

  function kindMatches(node, filter) {
    if (!filter || filter === 'all') return true;
    return safeKind(node.kind) === filter;
  }

  function resolveApi(ctx) {
    const viaCtx = ctx && ctx.api;
    if (viaCtx && typeof viaCtx === 'object') return viaCtx;
    if (typeof window !== 'undefined' && window.flipbook && window.flipbook.bookIntel) return window.flipbook.bookIntel;
    if (typeof window !== 'undefined' && window.BookIntel && window.BookIntel.api) return window.BookIntel.api;
    return null;
  }

  function bookTitle(id) {
    const books = (state.ctx && (state.ctx.books || (state.ctx.library && state.ctx.library.books))) || [];
    if (Array.isArray(books)) {
      for (const b of books) {
        if (b && String(pick(b.id, b.bookId)) === String(id)) {
          return String(pick(b.title, b.name, tpl(STRINGS.bookCurrent, { id: id })));
        }
      }
    }
    return tpl(STRINGS.bookCurrent, { id: id });
  }

  function resolveBookId(ctx) {
    const direct = pick(ctx && ctx.bookId, ctx && ctx.currentBookId,
      ctx && ctx.book && ctx.book.id, ctx && ctx.selectedBook && ctx.selectedBook.id);
    if (direct !== null) return direct;
    if (typeof window !== 'undefined' && window.Reader && window.Reader.bookId) return window.Reader.bookId;
    const books = (ctx && (ctx.books || (ctx.library && ctx.library.books))) || [];
    if (Array.isArray(books) && books.length === 1) return pick(books[0].id, books[0].bookId);
    return null;
  }

  const state = {
    ctx: {}, api: null, root: null, bookId: null, documentId: null,
    data: null, tree: null, refs: {}, selectedId: null, focusId: null,
    expanded: new Set(), visible: [], kindFilter: 'all', loadedKey: null,
    off: null, poll: null, activeJob: null, lastTerminalJobId: null,
    rebuildJobId: null
  };

  function setStatus(message, kind) {
    const el = state.refs.status;
    if (!el) return;
    el.textContent = String(message || '');
    el.setAttribute('data-kind', kind || 'info');
  }

  function toast(message) {
    setStatus(message);
    const ctx = state.ctx;
    if (ctx && typeof ctx.toast === 'function') {
      try { ctx.toast(String(message)); } catch (_) { /* advisory only */ }
    }
  }

  function getParent(node) {
    if (!node || !node.parentId || !state.tree) return null;
    return state.tree.byId.get(node.parentId) || null;
  }

  function subtreeIds(nodeId) {
    const out = new Set();
    const start = state.tree && state.tree.byId.get(String(nodeId));
    if (!start) return out;
    const stack = [start];
    while (stack.length) {
      const node = stack.pop();
      if (out.has(node.id)) continue;
      out.add(node.id);
      for (const c of node.children) stack.push(c);
    }
    return out;
  }

  /* ---------------- tree rendering & keyboard ---------------- */

  function applyRoving() {
    const items = state.visible.map((v) => v.el);
    if (!items.length) return;
    let target = items.find((el) => el.getAttribute('data-node-id') === state.focusId) || items[0];
    items.forEach((el) => el.setAttribute('tabindex', el === target ? '0' : '-1'));
  }

  function focusAt(index) {
    if (!state.visible.length) return;
    const i = Math.max(0, Math.min(state.visible.length - 1, index));
    const entry = state.visible[i];
    state.focusId = entry.node.id;
    applyRoving();
    if (typeof entry.el.focus === 'function') entry.el.focus();
  }

  function focusNode(id) {
    const idx = state.visible.findIndex((v) => v.node.id === String(id));
    if (idx >= 0) focusAt(idx);
  }

  function toggleNode(node) {
    if (!node || !node.children.length) return;
    if (state.expanded.has(node.id)) state.expanded.delete(node.id);
    else state.expanded.add(node.id);
    renderTree();
  }

  function onTreeKey(ev, node) {
    const key = ev && ev.key;
    if (!KEY_KEYS.includes(key)) return;
    if (ev.preventDefault) ev.preventDefault();
    const idx = state.visible.findIndex((v) => v.node.id === node.id);
    if (idx < 0) return;

    if (key === 'ArrowRight') {
      if (node.children.length && !state.expanded.has(node.id)) { toggleNode(node); focusNode(node.id); }
      else if (node.children.length) focusNode(node.children[0].id);
      return;
    }
    if (key === 'ArrowLeft') {
      if (node.children.length && state.expanded.has(node.id)) { toggleNode(node); focusNode(node.id); }
      else { const parent = getParent(node); if (parent) focusNode(parent.id); }
      return;
    }
    if (key === 'ArrowDown') { focusAt(idx + 1); return; }
    if (key === 'ArrowUp') { focusAt(idx - 1); return; }
    if (key === 'Home') { focusAt(0); return; }
    if (key === 'End') { focusAt(state.visible.length - 1); return; }
    selectNode(node); // Enter / Space
  }

  function renderTree() {
    const host = state.refs.tree;
    if (!host) return;
    clear(host);
    state.visible = [];

    if (!state.tree || !state.tree.roots.length) {
      host.appendChild(h('div', { class: 'bi-structure-empty', text: STRINGS.emptyTitle }));
      return;
    }

    const filtered = filterTree(state.tree.roots, (node) => kindMatches(node, state.kindFilter));
    if (!filtered.length) {
      host.appendChild(h('div', { class: 'bi-structure-empty', text: STRINGS.treeEmptyKind }));
      return;
    }

    const tree = h('div', { class: 'bi-structure-tree', role: 'tree', 'aria-label': STRINGS.treeLabel });
    for (const entry of filtered) {
      // Wrapped entries are shallow copies from filterTree; keep the original node
      // identity for selection/navigation by looking it up in byId.
      const original = state.tree.byId.get(entry.node.id) || entry.node;
      tree.appendChild(renderFilteredNode(original, entry.children, 1));
    }
    host.appendChild(tree);
    applyRoving();
  }

  function renderFilteredNode(node, filteredChildren, depth) {
    const hasKids = filteredChildren.length > 0;
    const expanded = state.expanded.has(node.id);
    const selected = state.selectedId === node.id;
    const item = h('div', {
      class: 'bi-structure-node' + (selected ? ' is-selected' : ''),
      role: 'treeitem',
      'aria-level': String(depth),
      'aria-expanded': hasKids ? String(expanded) : null,
      'aria-selected': String(selected),
      'aria-label': [node.title, pageLabel(node), confWord(node.confidence)].join(', '),
      tabindex: '-1',
      'data-node-id': node.id
    });
    const row = h('div', { class: 'bi-structure-row' });
    if (hasKids) {
      row.appendChild(h('button', {
        type: 'button', class: 'bi-structure-twisty', tabindex: '-1', 'aria-hidden': 'true',
        title: expanded ? STRINGS.ariaCollapse.replace('{title}', node.title) : STRINGS.ariaExpand.replace('{title}', node.title),
        text: expanded ? '▾' : '▸',
        onclick: function (ev) {
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          toggleNode(node);
        }
      }));
    } else {
      row.appendChild(h('span', { class: 'bi-structure-twisty is-empty', 'aria-hidden': 'true' }));
    }
    row.appendChild(h('span', { class: 'bi-structure-title', text: node.title }));
    row.appendChild(h('span', { class: 'bi-structure-kind bi-structure-kind-' + safeKind(node.kind), text: kindLabel(node.kind) }));
    row.appendChild(h('span', { class: 'bi-structure-pages bi-mono', text: pageLabel(node) }));
    row.appendChild(h('span', {
      class: 'bi-structure-confidence ' + confClass(node.confidence),
      text: fmtPct(node.confidence),
      'aria-label': tpl(STRINGS.confidenceLabel, { value: fmtPct(node.confidence) }),
      title: confWord(node.confidence)
    }));
    item.appendChild(row);

    if (hasKids && expanded) {
      const group = h('div', { class: 'bi-structure-group', role: 'group' });
      for (const child of filteredChildren) {
        const originalChild = state.tree.byId.get(child.node.id) || child.node;
        group.appendChild(renderFilteredNode(originalChild, child.children, depth + 1));
      }
      item.appendChild(group);
    }
    item.addEventListener('click', function () { selectNode(node); });
    item.addEventListener('keydown', function (ev) { onTreeKey(ev, node); });
    state.visible.push({ node: node, el: item });
    return item;
  }

  function expandDefaults(roots) {
    for (const root of roots) {
      if (root.children.length) state.expanded.add(root.id);
      for (const child of root.children) if (child.children.length) state.expanded.add(child.id);
    }
  }

  /* ---------------- selection, details, navigation ---------------- */

  function navigateTo(node) {
    const page = pageOf(node);
    setStatus(tpl(STRINGS.pageRef, { page: pageLabel(node) }));
    if (page === null) return false;

    const ctx = state.ctx || {};
    const bookId = state.bookId;
    const payload = { bookId: bookId, page: page, nodeId: node.id, node: node, title: node.title };
    const attempts = [];

    if (typeof ctx.openPage === 'function') attempts.push(() => ctx.openPage(payload));
    if (typeof ctx.navigate === 'function') {
      attempts.push(() => (ctx.navigate.length >= 2
        ? ctx.navigate('publication', payload)
        : ctx.navigate(payload)));
    }
    if (typeof ctx.openBook === 'function') {
      attempts.push(() => ctx.openBook({ id: bookId, bookId: bookId, page: page, nodeId: node.id, node: node }));
    }
    if (typeof window !== 'undefined' && window.Reader && typeof window.Reader.goToPageNumber === 'function') {
      attempts.push(() => window.Reader.goToPageNumber(page));
    }

    for (const attempt of attempts) {
      try {
        const result = attempt();
        if (result && typeof result.catch === 'function') result.catch(() => {});
        return true;
      } catch (_) { /* try the next navigation surface */ }
    }
    setStatus(tpl(STRINGS.navUnavailable, { page: pageLabel(node) }), 'warn');
    return false;
  }

  function selectNode(node) {
    if (!node) return;
    state.selectedId = node.id;
    state.focusId = node.id;
    for (const entry of state.visible) {
      entry.el.setAttribute('aria-selected', String(entry.node.id === node.id));
    }
    applyRoving();
    renderDetail(node);
    navigateTo(node);
  }

  function appendHighlighted(host, text, query) {
    const source = String(text == null ? '' : text);
    const needle = String(query == null ? '' : query).trim();
    if (!needle) { host.textContent = source; return; }
    const lower = source.toLocaleLowerCase();
    const target = needle.toLocaleLowerCase();
    let from = 0;
    let at = lower.indexOf(target, from);
    while (at >= 0) {
      if (at > from) host.appendChild(document.createTextNode(source.slice(from, at)));
      host.appendChild(h('mark', { class: 'bi-structure-hit-mark', text: source.slice(at, at + target.length) }));
      from = at + target.length;
      at = lower.indexOf(target, from);
    }
    if (from < source.length) host.appendChild(document.createTextNode(source.slice(from)));
  }

  function renderDetail(node) {
    const host = state.refs.detail;
    if (!host) return;
    clear(host);
    if (!node) {
      host.appendChild(h('p', { class: 'bi-structure-muted', text: STRINGS.noSelection }));
      host.appendChild(h('div', { class: 'bi-structure-empty', text: STRINGS.emptyNote }));
      return;
    }

    const head = h('div', { class: 'bi-structure-detail-head' }, [
      h('h3', { class: 'bi-structure-detail-title', text: node.title }),
      h('div', { class: 'bi-structure-detail-meta' }, [
        h('span', { class: 'bi-structure-kind bi-structure-kind-' + safeKind(node.kind), text: kindLabel(node.kind) }),
        h('span', { class: 'bi-structure-pages bi-mono', text: pageLabel(node) }),
        h('span', { class: 'bi-structure-confidence ' + confClass(node.confidence), text: fmtPct(node.confidence), title: confWord(node.confidence) })
      ])
    ]);
    host.appendChild(head);

    host.appendChild(h('h4', { class: 'bi-structure-subhead', text: STRINGS.summaryLabel }));
    host.appendChild(h('p', {
      class: 'bi-structure-summary' + (node.summary ? '' : ' is-muted'),
      text: node.summary || STRINGS.noSummary
    }));

    host.appendChild(h('h4', { class: 'bi-structure-subhead', text: STRINGS.conceptsLabel }));
    if (node.concepts.length) {
      host.appendChild(h('p', { class: 'bi-structure-small bi-structure-muted', text: STRINGS.conceptHint }));
      const wrap = h('div', { class: 'bi-structure-chips' });
      for (const concept of node.concepts) {
        wrap.appendChild(h('button', {
          type: 'button', class: 'bi-structure-chip', text: concept,
          onclick: function () {
            if (state.refs.search) state.refs.search.value = concept;
            runSearch();
          }
        }));
      }
      host.appendChild(wrap);
    } else {
      host.appendChild(h('p', { class: 'bi-structure-small bi-structure-muted', text: STRINGS.noConcepts }));
    }

    const explainHost = h('div', { style: { 'margin-top': '12px' } });
    const explainBtn = h('button', {
      type: 'button', class: 'bi-btn gemini', text: '✦ Explain section with Gemini'
    });
    function runExplainSection() {
      const bridge = api();
      const B = window.BookIntel;
      if (!bridge || typeof bridge.geminiExplain !== 'function' || !B || !B.gemini) {
        if (B && B.gemini) B.gemini.renderExplainBox(explainHost, { error: new Error('Gemini explain bridge is unavailable.') });
        return;
      }
      explainBtn.disabled = true;
      B.gemini.renderExplainBox(explainHost, { loading: true });
      Promise.resolve(bridge.geminiExplain({
        type: 'structure',
        item: node,
        text: [node.title, node.summary, (node.concepts || []).join(', ')].filter(Boolean).join('\n'),
        bookId: state.bookId
      })).then(function (r) {
        explainBtn.disabled = false;
        B.gemini.renderExplainBox(explainHost, { data: B.gemini.unwrap(r) }, function () { explainHost.innerHTML = ''; });
      }).catch(function (err) {
        explainBtn.disabled = false;
        B.gemini.renderExplainBox(explainHost, { error: err, retry: runExplainSection });
      });
    }
    explainBtn.addEventListener('click', runExplainSection);
    host.appendChild(h('div', { class: 'bi-row', style: { 'margin-top': '12px' } }, [explainBtn]));
    host.appendChild(explainHost);
  }

  /* ---------------- search ---------------- */

  function hitNode(hit) {
    const id = pick(hit && hit.nodeId, hit && hit.node_id);
    return id === null || !state.tree ? null : (state.tree.byId.get(String(id)) || null);
  }

  function renderHits(hits, query) {
    const host = state.refs.hits;
    if (!host) return;
    clear(host);
    if (!hits.length) {
      host.appendChild(h('p', { class: 'bi-structure-empty', text: tpl(STRINGS.noHits, { query: query }) }));
      return;
    }
    const countKey = hits.length === 1 ? 'hitsCountOne' : 'hitsCount';
    host.appendChild(h('div', { class: 'bi-structure-hits-count', text: tpl(STRINGS[countKey], { count: fmtNumber(hits.length) }) }));
    const list = h('ul', { class: 'bi-structure-hits' });
    for (const hit of hits) {
      const node = hitNode(hit);
      const label = pageLabel(hit);
      const row = h('li', {
        class: 'bi-structure-hit',
        role: 'button',
        tabindex: '0',
        'data-node-id': node ? node.id : String(pick(hit.nodeId, '')),
        onclick: function () {
          if (node) selectNode(node);
          else setStatus(tpl(STRINGS.pageRef, { page: label }));
        },
        onkeydown: function (ev) {
          if (ev && (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') && ev.preventDefault) ev.preventDefault();
          if (node) selectNode(node);
          else setStatus(tpl(STRINGS.pageRef, { page: label }));
        }
      }, [
        h('div', { class: 'bi-structure-hit-head' }, [
          h('span', { class: 'bi-structure-hit-title', text: String(pick(hit.title, STRINGS.pageUnknown)) }),
          h('span', { class: 'bi-structure-kind bi-structure-kind-' + safeKind(hit.kind), text: kindLabel(hit.kind) }),
          h('span', { class: 'bi-structure-pages bi-mono', text: label })
        ])
      ]);
      const snippet = h('p', { class: 'bi-structure-hit-snippet' });
      appendHighlighted(snippet, pick(hit.snippet, ''), query);
      row.appendChild(snippet);
      list.appendChild(row);
    }
    host.appendChild(list);
  }

  function runSearch() {
    const query = state.refs.search ? String(state.refs.search.value || '').trim() : '';
    setStatus(query ? STRINGS.searching : '');
    if (!query) {
      const host = state.refs.hits;
      if (host) clear(host);
      return;
    }
    const api = state.api;
    if (!api || typeof api.structureSearch !== 'function') {
      renderHits([], query);
      setStatus(STRINGS.errorNoApi, 'error');
      return;
    }
    Promise.resolve()
      .then(() => api.structureSearch(state.bookId, query))
      .then(unwrap)
      .then((data) => {
        let hits = [];
        if (Array.isArray(data)) hits = data;
        else if (data && Array.isArray(data.results)) hits = data.results;
        else if (data && Array.isArray(data.hits)) hits = data.hits;

        const scope = state.selectedId ? subtreeIds(state.selectedId) : null;
        if (scope) hits = hits.filter((hit) => scope.has(String(pick(hit && hit.nodeId, hit && hit.node_id, ''))));
        renderHits(hits, query);

        const scopeEl = state.refs.scope;
        if (scopeEl) {
          scopeEl.textContent = state.selectedId
            ? tpl(STRINGS.searchScope, { title: (state.tree && state.tree.byId.get(state.selectedId) || {}).title || '' })
            : STRINGS.searchScopeAll;
        }
        if (scope) setStatus(STRINGS.searchScopeNote);
      })
      .catch((err) => {
        renderHits([], query);
        setStatus((err && err.message) || STRINGS.errorGeneric, 'error');
      });
  }

  /* ---------------- rebuild progress & events ---------------- */

  function stopPolling() {
    if (state.poll) {
      clearInterval(state.poll);
      state.poll = null;
    }
  }

  function startPolling() {
    if (state.poll || !state.api || typeof state.api.jobsList !== 'function') return;
    state.poll = setInterval(refreshJobs, 1500);
  }

  function isStructureJob(job) {
    if (!job) return false;
    return /structur/i.test(String(pick(job.type, '')));
  }

  function matchesBook(job) {
    if (!job) return false;
    const docId = state.documentId;
    if (docId !== null && docId !== undefined && job.documentId != null) return String(job.documentId) === String(docId);
    if (state.bookId != null) {
      if (job.bookId != null && String(job.bookId) === String(state.bookId)) return true;
      if (job.payload && String(pick(job.payload.bookId, '')) === String(state.bookId)) return true;
      if (docId === null || docId === undefined) return true; // no document id yet: accept structure jobs
      return false;
    }
    return true;
  }

  function statusWord(status) {
    const s = String(status || '').toLowerCase();
    if (s === 'queued') return STRINGS.jobQueued;
    if (s === 'running' || s === 'started' || s === 'progress') return STRINGS.jobRunning;
    if (s === 'done' || s === 'completed') return STRINGS.jobDone;
    if (s === 'failed' || s === 'error') return STRINGS.jobFailed;
    if (s === 'cancelled' || s === 'canceled') return STRINGS.jobCancelled;
    if (s === 'paused') return STRINGS.jobPaused;
    if (s === 'resumed') return STRINGS.jobResumed;
    if (s === 'retrying') return STRINGS.jobRetrying;
    return STRINGS.jobUnknown;
  }

  function renderProgress(job) {
    const host = state.refs.progress;
    if (!host) return;
    clear(host);

    if (!job) {
      host.className = 'bi-structure-progress is-idle';
      return;
    }

    host.className = 'bi-structure-progress';
    const status = String(pick(job.status, ''));
    const done = num(job.progress, null);
    const total = num(job.total, null);
    const hasNumbers = done !== null && total !== null && total > 0;
    const pct = hasNumbers
      ? Math.max(0, Math.min(100, Math.round((done / total) * 100)))
      : (TERMINAL.has(status.toLowerCase()) && status.toLowerCase() === 'done' ? 100 : null);

    const label = h('div', { class: 'bi-structure-progress-label' }, [
      h('span', { class: 'bi-structure-progress-status', text: tpl(STRINGS.jobStatus, { status: statusWord(status) }) }),
      h('span', { class: 'bi-structure-progress-message bi-small', text: String(pick(job.message, '')) })
    ]);
    if (job.updatedAt) {
      label.appendChild(h('span', { class: 'bi-structure-progress-date bi-small bi-muted', text: tpl(STRINGS.jobUpdated, { date: fmtDate(job.updatedAt) }) }));
    }
    host.appendChild(label);

    const trackAttrs = {
      class: 'bi-structure-progress-track', role: 'progressbar',
      'aria-label': STRINGS.jobLabel, 'aria-valuemin': '0', 'aria-valuemax': '100'
    };
    if (pct !== null) trackAttrs['aria-valuenow'] = String(pct);
    const track = h('div', trackAttrs);
    const fill = h('span', {
      class: 'bi-structure-progress-fill' + (pct === null ? ' is-indeterminate' : ''),
      style: pct === null ? {} : { width: pct + '%' }
    });
    track.appendChild(fill);
    host.appendChild(track);
    if (pct === null) {
      host.appendChild(h('p', { class: 'bi-structure-small bi-structure-muted', text: STRINGS.jobIndeterminate }));
    }
  }

  function refreshJobs() {
    const api = state.api;
    if (!api || typeof api.jobsList !== 'function') return;
    Promise.resolve()
      .then(() => api.jobsList({ limit: 50 }))
      .then(unwrap)
      .then((payload) => {
        const jobs = Array.isArray(payload)
          ? payload
          : ((payload && (payload.jobs || payload.items)) || []);
        const candidates = jobs.filter((job) => isStructureJob(job) && matchesBook(job));
        candidates.sort((a, b) => Number(pick(b.id, 0)) - Number(pick(a.id, 0)));
        const job = candidates[0] || null;
        state.activeJob = job;
        renderProgress(job);

        const status = String(pick(job && job.status, '')).toLowerCase();
        if (job && !TERMINAL.has(status)) {
          if (state.rebuildJobId === null || String(pick(job.id, '')) === String(state.rebuildJobId)) startPolling();
        } else {
          stopPolling();
        }
        if (job && TERMINAL.has(status) && String(pick(job.id, '')) !== state.lastTerminalJobId) {
          state.lastTerminalJobId = String(pick(job.id, ''));
          if (typeof loadTree === 'function' && state.root) {
            loadTree();
            toast(status === 'done' ? STRINGS.rebuildDone : tpl(STRINGS.rebuildFailed, { message: statusWord(status) }));
          }
        }
        if (state.refs.rebuild) state.refs.rebuild.disabled = !!(job && !TERMINAL.has(status));
      })
      .catch(() => { /* progress is advisory; invoke reconciliation keeps truth */ });
  }

  function rebuild() {
    const api = state.api;
    if (!state.bookId) { toast(STRINGS.emptySelectBook); return; }
    if (!api || typeof api.structureRebuild !== 'function') { toast(STRINGS.errorNoApi); return; }
    if (state.refs.rebuild) state.refs.rebuild.disabled = true;
    setStatus(tpl(STRINGS.jobStatus, { status: STRINGS.jobQueued }));
    renderProgress({ status: 'queued', message: STRINGS.jobQueued });
    Promise.resolve()
      .then(() => api.structureRebuild(state.bookId))
      .then(unwrap)
      .then((launch) => {
        state.rebuildJobId = pick(launch && launch.jobId, launch && launch.id, null);
        toast(STRINGS.rebuildStarted);
        startPolling();
        refreshJobs();
      })
      .catch((err) => {
        if (state.refs.rebuild) state.refs.rebuild.disabled = false;
        toast(tpl(STRINGS.rebuildFailed, { message: (err && err.message) || STRINGS.errorGeneric }));
      });
  }

  function onEvent(evt) {
    if (!evt || typeof evt !== 'object') return;
    const name = String(pick(evt.name, ''));
    if (/job$/.test(name)) {
      const job = evt.job || {};
      if (isStructureJob(job) && matchesBook(job)) refreshJobs();
      return;
    }
    if (/structure/i.test(name)) {
      const eventBook = pick(evt.bookId, (evt.document && evt.document.bookId));
      if (eventBook === null || String(eventBook) === String(state.bookId)) loadTree();
    }
  }

  function ensureEvents() {
    if (state.off || !state.api || typeof state.api.onEvent !== 'function') return;
    try { state.off = state.api.onEvent(onEvent); } catch (_) { state.off = null; }
  }

  function cleanupEvents() {
    if (typeof state.off === 'function') {
      try { state.off(); } catch (_) { /* best effort */ }
    }
    state.off = null;
    stopPolling();
  }

  /* ---------------- data loading ---------------- */

  function showEmpty(title, note) {
    const host = state.refs.tree;
    if (!host) return;
    clear(host);
    const box = h('div', { class: 'bi-structure-empty' }, [
      h('strong', { class: 'bi-structure-empty-title', text: title }),
      h('p', { text: note })
    ]);
    const retry = h('button', { type: 'button', class: 'bi-btn', text: STRINGS.errorRetry, onclick: loadTree });
    box.appendChild(retry);
    host.appendChild(box);
    const detail = state.refs.detail;
    if (detail) { clear(detail); detail.appendChild(h('p', { class: 'bi-structure-muted', text: STRINGS.emptyNoteScanned })); }
    state.visible = [];
  }

  function loadTree() {
    const api = state.api;
    if (!state.bookId) { showEmpty(STRINGS.emptySelectBook, STRINGS.emptyNote); return; }
    if (!api || typeof api.structureGet !== 'function') { showEmpty(STRINGS.errorTitle, STRINGS.errorNoApi); return; }

    setStatus(STRINGS.loading);
    Promise.resolve()
      .then(() => api.structureGet(state.bookId))
      .then(unwrap)
      .then((data) => {
        if (!data) throw new Error(STRINGS.errorGeneric);
        const raw = pick(data.tree, data.nodes, data);
        const rawNodes = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.nodes) ? raw.nodes : []);
        const built = buildTree(rawNodes);
        state.data = data;
        state.tree = built;
        state.documentId = pick(data.documentId, data.doc_id, state.bookId);

        const key = String(state.bookId) + ':' + String(state.documentId);
        if (state.loadedKey !== key) {
          state.loadedKey = key;
          state.expanded = new Set();
          state.selectedId = null;
          state.focusId = null;
          state.lastTerminalJobId = null;
          expandDefaults(built.roots);
        }
        if (state.selectedId && !built.byId.has(state.selectedId)) state.selectedId = null;

        if (state.refs.count) {
          const ck = built.count === 1 ? 'chapterCountOne' : 'chapterCount';
          state.refs.count.textContent = tpl(STRINGS[ck], { count: fmtNumber(built.count) });
        }
        if (state.refs.scope && !state.selectedId) state.refs.scope.textContent = STRINGS.searchScopeAll;

        if (!built.count) {
          showEmpty(STRINGS.emptyTitle, STRINGS.emptyNoteScanned);
        } else {
          renderTree();
          renderDetail(state.selectedId ? built.byId.get(state.selectedId) : null);
        }
        setStatus('');
        refreshJobs();
      })
      .catch((err) => {
        showEmpty(STRINGS.errorTitle, (err && err.message) || STRINGS.errorGeneric);
      });
  }

  /* ---------------- panel lifecycle ---------------- */

  function renderBookSelect(select) {
    clear(select);
    const books = (state.ctx && (state.ctx.books || (state.ctx.library && state.ctx.library.books))) || [];
    const options = [];
    if (Array.isArray(books)) {
      for (const b of books) {
        if (!b) continue;
        const id = pick(b.id, b.bookId);
        if (id !== null) options.push({ id: String(id), title: String(pick(b.title, b.name, tpl(STRINGS.bookCurrent, { id: id }))) });
      }
    }
    if (state.bookId !== null && !options.some((o) => o.id === String(state.bookId))) {
      options.unshift({ id: String(state.bookId), title: bookTitle(state.bookId) });
    }
    if (!options.length) select.appendChild(h('option', { value: '', text: STRINGS.bookSelectPlaceholder }));
    for (const option of options) {
      select.appendChild(h('option', {
        value: option.id, text: option.title,
        selected: String(state.bookId) === option.id ? 'selected' : null
      }));
    }
  }

  function render(container, ctx) {
    state.ctx = ctx || {};
    state.api = resolveApi(state.ctx);
    cleanupEvents();
    const resolved = resolveBookId(state.ctx);
    if (resolved !== null) state.bookId = resolved;

    clear(container);
    const root = h('div', { class: 'bi-structure' });

    root.appendChild(h('div', { class: 'bi-structure-head' }, [
      h('h2', { class: 'bi-structure-title', text: STRINGS.panelTitle }),
      h('p', { class: 'bi-structure-subtitle bi-small bi-muted', text: STRINGS.subtitle })
    ]));

    const bookSelect = h('select', { class: 'bi-select', 'aria-label': STRINGS.bookSelectLabel });
    renderBookSelect(bookSelect);
    bookSelect.addEventListener('change', function () {
      state.bookId = bookSelect.value || null;
      state.loadedKey = null;
      state.selectedId = null;
      state.tree = null;
      state.data = null;
      state.documentId = null;
      const host = state.refs.hits;
      if (host) clear(host);
      loadTree();
    });
    state.refs.rebuild = h('button', {
      type: 'button', class: 'bi-btn primary', text: STRINGS.rebuild,
      onclick: rebuild
    });
    const actions = h('div', { class: 'bi-structure-actions' }, [
      h('button', { type: 'button', class: 'bi-btn', text: STRINGS.refresh, onclick: loadTree }),
      state.refs.rebuild
    ]);
    root.appendChild(h('div', { class: 'bi-structure-toolbar' }, [
      h('div', { class: 'bi-structure-field' }, [
        h('label', { class: 'bi-structure-label', text: STRINGS.bookSelectLabel }),
        bookSelect
      ]),
      h('div', { class: 'bi-structure-field is-actions' }, [actions])
    ]));

    state.refs.progress = h('div', { class: 'bi-structure-progress is-idle' });
    root.appendChild(state.refs.progress);

    const filter = h('select', { class: 'bi-select', 'aria-label': STRINGS.filterLabel });
    for (const kind of ['all', 'chapter', 'section', 'appendix', 'references']) {
      const key = 'kind' + kind.charAt(0).toUpperCase() + kind.slice(1);
      filter.appendChild(h('option', {
        value: kind, text: STRINGS[key], selected: state.kindFilter === kind ? 'selected' : null
      }));
    }
    filter.addEventListener('change', function () { state.kindFilter = filter.value; renderTree(); });
    const search = h('input', {
      class: 'bi-input', type: 'search', placeholder: STRINGS.searchPlaceholder,
      'aria-label': STRINGS.searchLabel
    });
    search.addEventListener('keydown', function (ev) {
      if (ev && ev.key === 'Enter') { if (ev.preventDefault) ev.preventDefault(); runSearch(); }
    });
    const searchActions = h('div', { class: 'bi-structure-actions' }, [
      h('button', { type: 'button', class: 'bi-btn primary', text: STRINGS.searchButton, onclick: runSearch }),
      h('button', {
        type: 'button', class: 'bi-btn', text: STRINGS.searchClear,
        onclick: function () { search.value = ''; const host = state.refs.hits; if (host) clear(host); setStatus(''); }
      })
    ]);
    state.refs.search = search;
    root.appendChild(h('div', { class: 'bi-structure-controls' }, [
      h('div', { class: 'bi-structure-field' }, [
        h('label', { class: 'bi-structure-label', text: STRINGS.filterLabel }), filter
      ]),
      h('div', { class: 'bi-structure-field is-grow' }, [
        h('label', { class: 'bi-structure-label', text: STRINGS.searchLabel }), search
      ]),
      h('div', { class: 'bi-structure-field is-actions' }, [searchActions])
    ]));
    state.refs.scope = h('span', { class: 'bi-structure-scope bi-small bi-muted', text: STRINGS.searchScopeAll });
    root.appendChild(state.refs.scope);

    state.refs.tree = h('div', { class: 'bi-structure-tree-host' });
    state.refs.count = h('span', { class: 'bi-structure-count bi-small bi-muted' });
    const treeCard = h('section', { class: 'bi-structure-card bi-structure-tree-card' }, [
      h('div', { class: 'bi-structure-card-head' }, [
        h('h3', { class: 'bi-structure-card-title', text: STRINGS.treeLabel }),
        state.refs.count
      ]),
      h('div', { class: 'bi-structure-actions is-compact' }, [
        h('button', {
          type: 'button', class: 'bi-btn bi-btn-small',
          text: STRINGS.expandAll,
          onclick: function () {
            if (!state.tree) return;
            for (const n of state.tree.byId.values()) if (n.children.length) state.expanded.add(n.id);
            renderTree();
          }
        }),
        h('button', {
          type: 'button', class: 'bi-btn bi-btn-small',
          text: STRINGS.collapseAll,
          onclick: function () { state.expanded = new Set(); renderTree(); }
        })
      ]),
      state.refs.tree
    ]);
    state.refs.count = treeCard.querySelector ? treeCard.querySelector('.bi-structure-count') : null;

    state.refs.hits = h('div', { class: 'bi-structure-hits-host' });
    state.refs.detail = h('div', { class: 'bi-structure-detail' });
    const sideCard = h('section', { class: 'bi-structure-card bi-structure-side-card' }, [
      h('h3', { class: 'bi-structure-card-title', text: STRINGS.detailTitle }),
      state.refs.detail,
      h('h3', { class: 'bi-structure-card-title', text: STRINGS.hitsTitle }),
      state.refs.hits
    ]);

    root.appendChild(h('div', { class: 'bi-structure-layout' }, [treeCard, sideCard]));
    state.refs.status = h('div', { class: 'bi-structure-status', role: 'status', 'aria-live': 'polite' });
    root.appendChild(state.refs.status);

    container.appendChild(root);
    state.root = root;
    ensureEvents();
    loadTree();
  }

  function activate() {
    state.api = resolveApi(state.ctx);
    ensureEvents();
  }

  function deactivate() {
    cleanupEvents();
    state.root = null;
    state.visible = [];
  }

  function register() {
    const win = (typeof window !== 'undefined') ? window : null;
    const kernel = win && win.BookIntel;
    if (!kernel || typeof kernel.registerPanel !== 'function') return;
    // Contract registration: { id:'structure', title:'Chapters', order:4,
    // icon:'C', render, activate, deactivate }
    window.BookIntel.registerPanel({
      id: 'structure',
      title: STRINGS.panelTitle,
      order: 4,
      icon: STRINGS.panelIcon,
      render: render,
      activate: activate,
      deactivate: deactivate
    });
  }

  register();

  // Exposed for tests and for hosts that load the script before the kernel.
  const api = {
    STRINGS, render, activate, deactivate, register,
    _internal: { buildTree, normalizeNode, filterTree, kindMatches, pageLabel, statusWord, unwrap }
  };
  if (typeof window !== 'undefined') {
    window.BookIntelStructurePanel = api;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
