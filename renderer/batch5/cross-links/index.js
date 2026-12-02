/* ============================================================================
   FlipBook Batch 5 — Feature 46: Cross-document highlight/annotation linking
   Renderer UI. Browser IIFE, no build step, additive only.

   Public API:
     window.Batch5['cross-links'] = { name, init(ctx), destroy() }
     ctx = { bridge, host, on }

   Bridge ops used (all calls treated as potentially rejected):
     batch5:cross-links:suggest        -> related passages / proposals
     batch5:cross-links:link           -> confirm / reject / restore a proposal
     batch5:workspace-tabs:openAt      -> navigate to a passage (read-only call)

   Safety rules honoured here:
     - proposed links are ALWAYS dashed + "Needs confirmation", never solid;
     - unknown link status normalizes to "proposed" (never rendered as fact);
     - no innerHTML with data, no eval, no globals other than window.Batch5;
     - listeners live on our own [data-b5="cross-links"] root and are removed
       in destroy().
   ========================================================================== */
(() => {
  'use strict';

  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const NAME = 'cross-links';
  const OP_SUGGEST = 'batch5:cross-links:suggest';
  const OP_LINK = 'batch5:cross-links:link';
  const OP_OPEN = 'batch5:workspace-tabs:openAt';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ROOT_SEL = '[data-b5="' + NAME + '"]';

  const U = window.Batch5Util || null;

  /* ---------------------------------------------------------------- helpers */
  function el(tag, attrs, children) {
    if (U && typeof U.el === 'function') return U.el(tag, attrs, children);
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value == null || value === false) continue;
        if (key === 'class') node.className = String(value);
        else if (key === 'text') node.textContent = String(value);
        else node.setAttribute(key, String(value));
      }
    }
    appendChildren(node, children);
    return node;
  }

  function appendChildren(node, children) {
    if (Array.isArray(children)) {
      for (const child of children) {
        if (child == null) continue;
        node.appendChild(typeof child === 'string' || typeof child === 'number'
          ? document.createTextNode(String(child)) : child);
      }
    } else if (children != null) {
      node.appendChild(typeof children === 'string' || typeof children === 'number'
        ? document.createTextNode(String(children)) : children);
    }
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value == null || value === false) continue;
        node.setAttribute(key, String(value));
      }
    }
    return node;
  }

  function on(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return () => {};
    target.addEventListener(type, handler);
    return () => {
      try { target.removeEventListener(type, handler); } catch (_) { /* closed */ }
    };
  }

  function clamp(value, min, max, fallback) {
    if (U && typeof U.clamp === 'function') return U.clamp(value, min, max, fallback);
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function clampOpt(value, min, max) {
    return value == null || value === '' ? null : clamp(value, min, max, null);
  }

  let seq = 0;
  function uid(prefix) {
    seq = (seq + 1) % 100000;
    return (prefix || 'b5cl') + '_' + Date.now().toString(36) + seq.toString(36);
  }

  function asStr(value, fallback) {
    if (value == null) return fallback;
    const s = String(value).trim();
    return s ? s : fallback;
  }

  function short(value, max) {
    const s = String(value == null ? '' : value);
    return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '\u2026' : s;
  }

  function bookLabel(id) {
    for (const b of state.books) if (b.id === id) return b.title;
    return id == null ? 'Unknown book' : String(id);
  }

  function statusLabel(status) {
    if (status === 'confirmed') return 'Confirmed';
    if (status === 'rejected') return 'Rejected';
    return 'Needs confirmation';
  }

  /* ------------------------------------------------- data normalization
     The core module is authored by a sibling agent in parallel. These
     normalizers accept the most plausible payload shapes and deliberately
     fail safe: unknown status is "proposed", never "confirmed". */
  function normBook(raw) {
    if (raw == null) return null;
    if (typeof raw !== 'object') {
      const id = String(raw);
      return id ? { id, title: id } : null;
    }
    const id = asStr(raw.id != null ? raw.id : raw.bookId, null);
    if (id == null) return null;
    return { id, title: asStr(raw.title || raw.name, id) };
  }

  function normRef(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const info = src.book && typeof src.book === 'object' ? src.book : null;
    const doc = src.document && typeof src.document === 'object' ? src.document : null;
    const bookId = asStr(
      src.bookId != null ? src.bookId
        : (src.documentId != null ? src.documentId
          : (info && info.id != null ? info.id : (doc && doc.id != null ? doc.id : null))),
      null
    );
    const bookTitle = asStr(
      src.bookTitle || src.documentTitle || src.title
        || (info && (info.title || info.name)) || (doc && (doc.title || doc.name)),
      null
    );
    const r = src.rect && typeof src.rect === 'object' ? src.rect : null;
    let rect = null;
    if (r) {
      const x = clampOpt(r.x, 0, 1);
      const y = clampOpt(r.y, 0, 1);
      const w = clampOpt(r.w != null ? r.w : r.width, 0, 1);
      const h = clampOpt(r.h != null ? r.h : r.height, 0, 1);
      if (x != null && y != null && w != null && h != null) {
        rect = { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
      }
    }
    return {
      id: asStr(src.id, null),
      bookId,
      bookTitle,
      page: clampOpt(src.page, 1, 1000000),
      chapter: asStr(src.chapter, null),
      section: asStr(src.section, null),
      quote: typeof src.quote === 'string' ? src.quote.slice(0, 4000) : null,
      note: typeof src.note === 'string' ? src.note.slice(0, 4000) : null,
      rect
    };
  }

  /** Only normalized location fields cross the bridge on navigation. */
  function toOpenRef(ref) {
    const out = {};
    if (ref.bookId != null) out.bookId = ref.bookId;
    if (ref.page != null) out.page = ref.page;
    if (ref.quote != null) out.quote = ref.quote;
    if (ref.chapter != null) out.chapter = ref.chapter;
    if (ref.section != null) out.section = ref.section;
    if (ref.rect) out.rect = ref.rect;
    if (ref.note != null) out.note = ref.note;
    return out;
  }

  function normStatus(raw, confirmedFlag) {
    const s = String(raw == null ? '' : raw).toLowerCase();
    // Tentative language wins: "needs confirmation", "not confirmed" and
    // "unconfirmed" all contain "confirm" but are NOT confirmed links.
    if (/needs[ _-]?confirm|not[ _-]?confirm|unconfirm|propos|candidate|pending|suggest|tentative|review|unverif|inferr|derived/.test(s)) return 'proposed';
    if (/reject|deny|declin|discard/.test(s)) return 'rejected';
    if (/confirm|accept|approv|active/.test(s)) return 'confirmed';
    if (confirmedFlag === true) return 'confirmed';
    return 'proposed';
  }

  function normScore(raw) {
    if (raw == null) return null;
    let n = Number(raw);
    if (!Number.isFinite(n) && raw && typeof raw === 'object') n = Number(raw.confidence);
    if (!Number.isFinite(n)) return null;
    if (n > 1 && n <= 100) n = n / 100;
    return clamp(n, 0, 1, null);
  }

  function normEvidence(raw) {
    if (raw == null) return [];
    let list;
    if (Array.isArray(raw)) list = raw;
    else if (typeof raw === 'object') list = Object.keys(raw).map(k => ({ term: k, weight: raw[k] }));
    else list = [String(raw)];
    const out = [];
    for (const item of list) {
      if (item == null) continue;
      if (typeof item === 'string') {
        const term = item.trim();
        if (term) out.push({ term, weight: null });
      } else if (typeof item === 'object') {
        const term = asStr(item.term || item.text || item.value || item.match || item.token, null);
        if (term) out.push({ term, weight: normScore(item.weight != null ? item.weight : item.score) });
      }
    }
    return out.slice(0, 12);
  }

  function normConcept(raw) {
    if (raw == null) return null;
    if (typeof raw === 'string') return asStr(raw, null);
    if (typeof raw === 'object') return asStr(raw.name || raw.title || raw.label || raw.concept, null);
    return null;
  }

  function normLink(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const source = normRef(src.source != null ? src.source
      : (src.from != null ? src.from : (src.a != null ? src.a : src.sourceRef)));
    const target = normRef(src.target != null ? src.target
      : (src.to != null ? src.to : (src.b != null ? src.b : src.targetRef)));
    const concept = normConcept(src.concept != null ? src.concept
      : (src.topic != null ? src.topic : (src.group && (src.group.name || src.group.title))));
    return {
      id: asStr(src.id != null ? src.id : src.linkId, uid('b5cl')),
      source,
      target,
      concept: concept || 'General',
      score: normScore(src.score != null ? src.score : src.confidence),
      evidence: normEvidence(src.evidence != null ? src.evidence
        : (src.matches != null ? src.matches : src.sharedTerms)),
      status: normStatus(src.status != null ? src.status : src.state,
        src.confirmed === true || src.accepted === true),
      note: asStr(src.note, null)
    };
  }

  function unwrap(result) {
    if (result && typeof result === 'object'
      && Object.prototype.hasOwnProperty.call(result, 'ok')) return result.data;
    return result;
  }

  function normalizeBundle(raw) {
    const data = unwrap(raw);
    if (Array.isArray(data)) return { links: data.map(normLink), books: [], concepts: [] };
    const obj = data && typeof data === 'object' ? data : {};
    const rawLinks = obj.links || obj.candidates || obj.proposals || obj.items || obj.results || [];
    const links = (Array.isArray(rawLinks) ? rawLinks : []).map(normLink);
    const books = (Array.isArray(obj.books) ? obj.books : [])
      .map(normBook).filter(Boolean);
    const concepts = [];
    if (Array.isArray(obj.concepts)) {
      for (const c of obj.concepts) {
        const name = normConcept(c);
        if (name) concepts.push({ name });
      }
    }
    return { links, books, concepts };
  }

  /* ------------------------------------------------------------------ state */
  let ctx = {};
  let root = null;
  let bodyEl = null;
  let summaryEl = null;
  let statusEl = null;
  let filtersEl = null;
  let mounted = false;
  const disposers = [];
  const state = {
    links: [],
    books: [],
    concepts: [],
    filters: { book: 'all', concept: 'all', status: 'all' },
    view: 'list',
    graphSelection: null,
    selectedId: null
  };

  /* ---------------------------------------------------------- derived data */
  function allBooks() {
    const map = new Map();
    state.books.forEach(b => map.set(b.id, b.title));
    state.links.forEach(l => {
      [l.source, l.target].forEach(a => {
        if (a.bookId == null) return;
        if (!map.has(a.bookId)) map.set(a.bookId, a.bookTitle || a.bookId);
      });
    });
    return Array.from(map, ([id, title]) => ({ id, title }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  function allConcepts() {
    const set = new Set();
    state.concepts.forEach(c => set.add(c.name));
    state.links.forEach(l => { if (l.concept) set.add(l.concept); });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  function visibleLinks() {
    const f = state.filters;
    return state.links.filter(l => {
      if (f.status !== 'all' && l.status !== f.status) return false;
      if (f.book !== 'all' && l.source.bookId !== f.book && l.target.bookId !== f.book) return false;
      if (f.concept !== 'all' && l.concept !== f.concept) return false;
      return true;
    });
  }

  function groupByConcept(links) {
    const groups = new Map();
    links.forEach(l => {
      const key = l.concept || 'General';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(l);
    });
    return Array.from(groups, ([name, items]) => ({ name, items }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /* --------------------------------------------------------------- bridge */
  function call(op, payload) {
    const bridge = ctx && ctx.bridge;
    if (!bridge || typeof bridge.call !== 'function') {
      return Promise.reject(new Error('Batch5 bridge unavailable'));
    }
    return Promise.resolve().then(() => bridge.call(op, payload || {}));
  }

  function setStatus(message) {
    if (statusEl) statusEl.textContent = message || '';
  }

  /* ------------------------------------------------------------ visibility
     The drawer is a surface the user asks for, never something that appears
     over the library on launch. The event lets the toolbar button that opened
     it keep its aria-expanded in step, including when Escape closes it. */
  function syncVisibility(open) {
    if (root) root.hidden = !open;
    try {
      document.dispatchEvent(new CustomEvent('batch5:cross-links:visibility', {
        detail: { open: Boolean(open) }
      }));
    } catch (_) { /* CustomEvent unavailable: the drawer still opens */ }
  }

  /** The book the user is looking at: the open document, else the selection. */
  function contextBookId() {
    const reader = window.Reader;
    if (reader && typeof reader.isOpen === 'function' && reader.isOpen()
      && reader.bookId != null) {
      return reader.bookId;
    }
    const store = window.Store;
    return store && store.state ? store.state.selectionId : null;
  }

  /** Scope the first view to the book in hand, when links reference it. */
  function focusBook(bookId) {
    if (bookId == null) return;
    const match = allBooks().find(b => String(b.id) === String(bookId));
    if (match) state.filters.book = match.id;
  }

  function refresh() {
    setStatus('Loading related passages\u2026');
    return call(OP_SUGGEST, {})
      .then(result => {
        const bundle = normalizeBundle(result);
        state.links = bundle.links;
        state.books = bundle.books;
        state.concepts = bundle.concepts;
        validateFilters();
        renderAll();
        const counts = countByStatus();
        setStatus(state.links.length
          ? counts.confirmed + ' confirmed \u00b7 ' + counts.proposed + ' needs confirmation'
          : 'No related passages found.');
      })
      .catch(() => {
        renderAll();
        setStatus('Related passages unavailable \u2014 showing offline view.');
      });
  }

  function countByStatus() {
    const counts = { confirmed: 0, proposed: 0, rejected: 0 };
    state.links.forEach(l => { counts[l.status] = (counts[l.status] || 0) + 1; });
    return counts;
  }

  function validateFilters() {
    const books = allBooks().map(b => b.id);
    const concepts = allConcepts();
    if (state.filters.book !== 'all' && books.indexOf(state.filters.book) < 0) state.filters.book = 'all';
    if (state.filters.concept !== 'all' && concepts.indexOf(state.filters.concept) < 0) state.filters.concept = 'all';
  }

  function decide(id, decision) {
    const link = state.links.find(l => l.id === id);
    if (!link || !decision) return;
    link.status = decision;                    // optimistic in-memory fallback
    renderAll();
    setStatus(decision === 'confirmed' ? 'Link confirmed.' : 'Link rejected.');
    call(OP_LINK, {
      id: link.id,
      status: decision,
      source: toOpenRef(link.source),
      target: toOpenRef(link.target),
      concept: link.concept
    }).then(() => setStatus('Link updated.'))
      .catch(() => setStatus('Change kept locally; could not save on this device.'));
  }

  function openAnchor(id, side) {
    const link = state.links.find(l => l.id === id);
    if (!link) return;
    const ref = toOpenRef(side === 'target' ? link.target : link.source);
    if (ref.bookId == null && ref.page == null) {
      setStatus('No navigation target recorded for this passage.');
      return;
    }
    call(OP_OPEN, ref)
      .then(() => setStatus('Opened passage.'))
      .catch(() => setStatus('Could not open passage on this device.'));
  }

  /* --------------------------------------------------------------- render */
  function buildSelect(labelText, key, options) {
    const select = el('select', {
      class: 'b5-cl-select', 'data-filter': key, 'aria-label': labelText
    });
    options.forEach(pair => select.appendChild(el('option', { value: pair[0], text: pair[1] })));
    select.value = state.filters[key];
    return el('label', { class: 'b5-cl-field' }, [
      el('span', { class: 'b5-cl-field__label', text: labelText }), select
    ]);
  }

  function rebuildFilters() {
    if (!filtersEl) return;
    filtersEl.replaceChildren(
      buildSelect('Filter by book', 'book',
        [['all', 'All books']].concat(allBooks().map(b => [b.id, b.title]))),
      buildSelect('Filter by concept', 'concept',
        [['all', 'All concepts']].concat(allConcepts().map(c => [c, c]))),
      buildSelect('Filter by status', 'status', [
        ['all', 'All statuses'],
        ['confirmed', 'Confirmed'],
        ['proposed', 'Needs confirmation'],
        ['rejected', 'Rejected']
      ])
    );
  }

  function renderAnchor(ref, side, linkId) {
    const label = ref.bookTitle || bookLabel(ref.bookId);
    const loc = [
      ref.chapter ? 'Ch. ' + ref.chapter : null,
      ref.section ? ref.section : null,
      ref.page != null ? 'p. ' + ref.page : null
    ].filter(Boolean).join(' \u00b7 ');
    const canOpen = ref.bookId != null || ref.page != null;
    const attrs = {
      type: 'button',
      class: 'b5-cl-anchor',
      'data-action': 'open',
      'data-side': side,
      'data-link-id': linkId,
      'data-focusable': '1',
      'aria-label': 'Open ' + label + (loc ? ', ' + loc : ''),
      title: canOpen ? 'Open this passage' : 'No book reference recorded for this passage'
    };
    if (!canOpen) attrs.disabled = true;
    const btn = el('button', attrs);
    btn.appendChild(el('span', { class: 'b5-cl-anchor__book', text: short(label, 40) }));
    if (loc) btn.appendChild(el('span', { class: 'b5-cl-anchor__loc', text: loc }));
    if (ref.quote) {
      btn.appendChild(el('blockquote', { class: 'b5-cl-quote', text: '\u201c' + ref.quote + '\u201d' }));
    } else if (ref.note) {
      btn.appendChild(el('p', { class: 'b5-cl-quote b5-cl-quote--note', text: ref.note }));
    } else {
      btn.appendChild(el('span', { class: 'b5-cl-anchor__missing', text: 'No passage text recorded' }));
    }
    return btn;
  }

  function renderCard(link) {
    const card = el('article', {
      class: 'b5-cl-card b5-cl-card--' + link.status,
      'data-link-id': link.id,
      'data-focusable': '1',
      tabindex: '0',
      role: 'listitem',
      'aria-label': statusLabel(link.status) + ': ' + link.concept
    });

    const top = el('div', { class: 'b5-cl-card__top' });
    top.appendChild(el('span', {
      class: 'b5-cl-badge b5-cl-badge--' + link.status, text: statusLabel(link.status)
    }));
    if (link.score != null) {
      top.appendChild(el('span', {
        class: 'b5-cl-score',
        text: Math.round(link.score * 100) + '% match',
        title: 'Similarity score supplied by the suggestion engine'
      }));
    }
    card.appendChild(top);
    card.appendChild(el('h4', { class: 'b5-cl-card__concept', text: link.concept }));

    if (link.status === 'proposed') {
      card.appendChild(el('p', {
        class: 'b5-cl-note',
        text: 'Candidate \u2014 matching terms are suggestive, not confirmed.'
      }));
    }

    const anchors = el('div', { class: 'b5-cl-anchors' });
    anchors.appendChild(renderAnchor(link.source, 'source', link.id));
    anchors.appendChild(el('span', { class: 'b5-cl-linkmark', 'aria-hidden': 'true', text: '\u2194' }));
    anchors.appendChild(renderAnchor(link.target, 'target', link.id));
    card.appendChild(anchors);

    if (link.evidence.length) {
      const ev = el('div', { class: 'b5-cl-evidence' });
      ev.appendChild(el('span', { class: 'b5-cl-evidence__label', text: 'Matching terms' }));
      const terms = el('ul', { class: 'b5-cl-terms' });
      link.evidence.forEach(t => terms.appendChild(el('li', { class: 'b5-cl-term', text: t.term })));
      ev.appendChild(terms);
      card.appendChild(ev);
    } else {
      card.appendChild(el('p', {
        class: 'b5-cl-evidence__empty', text: 'No matching terms supplied with this suggestion.'
      }));
    }

    const actions = el('div', { class: 'b5-cl-actions' });
    if (link.status === 'proposed') {
      actions.appendChild(el('button', {
        type: 'button', class: 'b5-cl-btn b5-cl-btn--confirm',
        'data-action': 'decide', 'data-decision': 'confirmed',
        'data-link-id': link.id, 'data-focusable': '1', text: 'Confirm'
      }));
      actions.appendChild(el('button', {
        type: 'button', class: 'b5-cl-btn b5-cl-btn--reject',
        'data-action': 'decide', 'data-decision': 'rejected',
        'data-link-id': link.id, 'data-focusable': '1', text: 'Reject'
      }));
    } else if (link.status === 'rejected') {
      actions.appendChild(el('button', {
        type: 'button', class: 'b5-cl-btn b5-cl-btn--restore',
        'data-action': 'decide', 'data-decision': 'proposed',
        'data-link-id': link.id, 'data-focusable': '1', text: 'Restore as proposal'
      }));
    } else {
      actions.appendChild(el('span', { class: 'b5-cl-confirmed-note', text: 'Confirmed link' }));
    }
    card.appendChild(actions);
    return card;
  }

  function renderList(links) {
    const wrap = el('div', { class: 'b5-cl-list' });
    if (!links.length) {
      wrap.appendChild(el('div', { class: 'b5-cl-empty', role: 'status' }, [
        el('p', {
          class: 'b5-cl-empty__title',
          text: state.links.length ? 'No links match these filters.' : 'No passages linked yet'
        }),
        el('p', {
          class: 'b5-cl-empty__hint',
          text: state.links.length
            ? 'Try a different book, concept, or status.'
            : 'Highlight a passage in two books that make the same point. Flipbook proposes the connection; you confirm it here.'
        }),
        state.links.length ? null : el('button', {
          type: 'button',
          class: 'b5-cl-empty__action',
          'data-action': 'refresh',
          'data-focusable': '1',
          text: 'Look for related passages'
        })
      ].filter(Boolean)));
      return wrap;
    }
    groupByConcept(links).forEach(group => {
      const section = el('section', { class: 'b5-cl-concept' });
      const heading = el('h3', { class: 'b5-cl-concept__title' });
      heading.appendChild(document.createTextNode(group.name)); // one concept per section
      heading.appendChild(el('span', { class: 'b5-cl-count', text: String(group.items.length) }));
      section.appendChild(heading);
      const cards = el('div', { class: 'b5-cl-cards', role: 'list' });
      group.items.forEach(link => cards.appendChild(renderCard(link)));
      section.appendChild(cards);
      wrap.appendChild(section);
    });
    return wrap;
  }

  /** Deterministic, dependency-free SVG graph: books on an outer ring,
      concepts on an inner ring. Edges are real links, styled by status. */
  function renderGraph(links) {
    const wrap = el('div', { class: 'b5-cl-graph' });
    const books = allBooks().filter(b =>
      links.some(l => l.source.bookId === b.id || l.target.bookId === b.id));
    const concepts = allConcepts().filter(c => links.some(l => l.concept === c));
    const cx = 320, cy = 230;
    const bookPos = new Map();
    const conceptPos = new Map();
    books.forEach((b, i) => {
      const a = books.length ? (i / books.length) * 2 * Math.PI - Math.PI / 2 : -Math.PI / 2;
      bookPos.set(b.id, { x: cx + Math.cos(a) * 196, y: cy + Math.sin(a) * 176 });
    });
    concepts.forEach((c, i) => {
      const a = concepts.length
        ? (i / concepts.length) * 2 * Math.PI - Math.PI / 2 + (books.length ? Math.PI / books.length : 0)
        : -Math.PI / 2;
      conceptPos.set(c, { x: cx + Math.cos(a) * 94, y: cy + Math.sin(a) * 84 });
    });

    const titleId = 'b5cl-graph-title';
    const svg = svgEl('svg', {
      class: 'b5-cl-svg', viewBox: '0 0 640 460', role: 'img', 'aria-labelledby': titleId
    });
    const title = svgEl('title', { id: titleId });
    title.textContent = 'Concept anchors across books';
    const desc = svgEl('desc');
    desc.textContent = links.length + ' links across ' + books.length + ' books and '
      + concepts.length + ' concepts. Solid lines are confirmed links; dashed lines need confirmation.';
    svg.appendChild(title);
    svg.appendChild(desc);

    const sel = state.graphSelection;
    const connected = sel ? new Set(links.filter(l => sel.kind === 'book'
      ? (l.source.bookId === sel.id || l.target.bookId === sel.id)
      : l.concept === sel.id).map(l => l.id)) : null;

    const edgeLayer = svgEl('g', { class: 'b5-cl-edges' });
    links.forEach(l => {
      const cp = conceptPos.get(l.concept);
      [l.source, l.target].forEach(a => {
        const bp = a.bookId != null ? bookPos.get(a.bookId) : null;
        if (!cp || !bp) return;
        edgeLayer.appendChild(svgEl('line', {
          class: 'b5-cl-edge b5-cl-edge--anchor' + (connected && !connected.has(l.id) ? ' is-dim' : ''),
          'data-link-id': l.id, x1: cp.x, y1: cp.y, x2: bp.x, y2: bp.y
        }));
      });
    });
    links.forEach(l => {
      const a = l.source.bookId != null ? bookPos.get(l.source.bookId) : null;
      const b = l.target.bookId != null ? bookPos.get(l.target.bookId) : null;
      if (!a || !b || (a.x === b.x && a.y === b.y)) return;
      const group = svgEl('g', {
        class: 'b5-cl-edgegrp' + (connected && !connected.has(l.id) ? ' is-dim' : ''),
        'data-link-id': l.id, 'data-focusable': '1', tabindex: '0', role: 'button',
        'aria-label': statusLabel(l.status) + ' link: ' + l.concept
      });
      group.appendChild(svgEl('line', {
        class: 'b5-cl-edge b5-cl-edge--' + l.status, x1: a.x, y1: a.y, x2: b.x, y2: b.y
      }));
      edgeLayer.appendChild(group);
    });
    svg.appendChild(edgeLayer);

    const nodeLayer = svgEl('g', { class: 'b5-cl-nodes' });
    books.forEach(b => {
      const p = bookPos.get(b.id);
      const isSelected = sel && sel.kind === 'book' && sel.id === b.id;
      const group = svgEl('g', {
        class: 'b5-cl-node b5-cl-node--book' + (isSelected ? ' is-selected' : ''),
        'data-node-kind': 'book', 'data-node-id': b.id, 'data-focusable': '1',
        tabindex: '0', role: 'button', 'aria-label': 'Book: ' + b.title
      });
      group.appendChild(svgEl('circle', { class: 'b5-cl-node__dot', cx: p.x, cy: p.y, r: 15 }));
      const label = svgEl('text', {
        class: 'b5-cl-node__label', x: p.x, y: p.y - 22, 'text-anchor': 'middle'
      });
      label.textContent = short(b.title, 22);
      group.appendChild(label);
      nodeLayer.appendChild(group);
    });
    concepts.forEach(c => {
      const p = conceptPos.get(c);
      const isSelected = sel && sel.kind === 'concept' && sel.id === c;
      const group = svgEl('g', {
        class: 'b5-cl-node b5-cl-node--concept' + (isSelected ? ' is-selected' : ''),
        'data-node-kind': 'concept', 'data-node-id': c, 'data-focusable': '1',
        tabindex: '0', role: 'button', 'aria-label': 'Concept: ' + c
      });
      group.appendChild(svgEl('rect', {
        class: 'b5-cl-node__box', x: p.x - 11, y: p.y - 11, width: 22, height: 22, rx: 5
      }));
      const label = svgEl('text', {
        class: 'b5-cl-node__label', x: p.x, y: p.y + 26, 'text-anchor': 'middle'
      });
      label.textContent = short(c, 20);
      group.appendChild(label);
      nodeLayer.appendChild(group);
    });
    svg.appendChild(nodeLayer);
    wrap.appendChild(svg);

    const legend = el('div', { class: 'b5-cl-legend' });
    legend.appendChild(el('span', { class: 'b5-cl-legend__item' }, [
      el('i', { class: 'b5-cl-legend__line b5-cl-legend__line--confirmed', 'aria-hidden': 'true' }),
      document.createTextNode('Confirmed')
    ]));
    legend.appendChild(el('span', { class: 'b5-cl-legend__item' }, [
      el('i', { class: 'b5-cl-legend__line b5-cl-legend__line--proposed', 'aria-hidden': 'true' }),
      document.createTextNode('Needs confirmation')
    ]));
    wrap.appendChild(legend);

    if (!links.length) {
      wrap.appendChild(el('p', {
        class: 'b5-cl-graph__empty',
        text: state.links.length ? 'No links match these filters.' : 'No links to graph yet.'
      }));
    }
    return wrap;
  }

  function activeFocusKey() {
    const a = document.activeElement;
    if (!a || !a.getAttribute || !root.contains(a)) return null;
    return a.getAttribute('data-link-id') || a.getAttribute('data-node-id') || a.getAttribute('data-action');
  }

  function renderAll() {
    if (!root) return;
    const focusKey = activeFocusKey();
    const links = visibleLinks();
    if (summaryEl) {
      const counts = countByStatus();
      summaryEl.textContent = state.links.length
        ? state.links.length + ' links \u00b7 ' + counts.confirmed + ' confirmed \u00b7 '
          + counts.proposed + ' needs confirmation'
        : 'No related passages yet';
    }
    rebuildFilters();
    const segs = root.querySelectorAll('[data-view]');
    Array.prototype.forEach.call(segs, btn => {
      const active = btn.getAttribute('data-view') === state.view;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('is-active', active);
    });
    const next = state.view === 'graph' ? renderGraph(links) : renderList(links);
    if (typeof bodyEl.replaceChildren === 'function') bodyEl.replaceChildren(next);
    else { while (bodyEl.firstChild) bodyEl.removeChild(bodyEl.firstChild); bodyEl.appendChild(next); }

    if (focusKey) {
      const candidates = root.querySelectorAll('[data-link-id],[data-node-id],[data-action]');
      for (const c of candidates) {
        if ((c.getAttribute('data-link-id') || c.getAttribute('data-node-id') || c.getAttribute('data-action')) === focusKey) {
          if (typeof c.focus === 'function') { c.focus(); break; }
        }
      }
    }
  }

  function buildRoot() {
    const rootNode = el('div', {
      id: 'crossLinksPanel',
      'data-b5': NAME,
      class: 'b5-root b5-cross-links b5-cl-root',
      role: 'region', 'aria-label': 'Related passages', tabindex: '-1'
    });

    const head = el('header', { class: 'b5-cl-head' });
    const titles = el('div', { class: 'b5-cl-head__titles' });
    titles.appendChild(el('h2', { class: 'b5-cl-title', text: 'Related passages' }));
    summaryEl = el('p', { class: 'b5-cl-sub', text: 'No related passages yet' });
    titles.appendChild(summaryEl);
    head.appendChild(titles);

    const headActions = el('div', { class: 'b5-cl-head__actions' });
    const segmented = el('div', { class: 'b5-cl-segmented', role: 'group', 'aria-label': 'View' });
    segmented.appendChild(el('button', {
      type: 'button', class: 'b5-cl-seg', 'data-action': 'view', 'data-view': 'list', text: 'List'
    }));
    segmented.appendChild(el('button', {
      type: 'button', class: 'b5-cl-seg', 'data-action': 'view', 'data-view': 'graph', text: 'Graph'
    }));
    headActions.appendChild(segmented);
    headActions.appendChild(el('button', {
      type: 'button', class: 'b5-cl-close', 'data-action': 'close',
      'aria-label': 'Close related passages', title: 'Close', text: '\u00d7'
    }));
    head.appendChild(headActions);
    rootNode.appendChild(head);

    filtersEl = el('div', { class: 'b5-cl-filters', role: 'group', 'aria-label': 'Filters' });
    rootNode.appendChild(filtersEl);

    bodyEl = el('div', { class: 'b5-cl-body' });
    rootNode.appendChild(bodyEl);

    const foot = el('footer', { class: 'b5-cl-foot' });
    statusEl = el('span', { class: 'b5-cl-status', role: 'status', 'aria-live': 'polite' });
    foot.appendChild(statusEl);
    foot.appendChild(el('button', {
      type: 'button', class: 'b5-cl-refresh', 'data-action': 'refresh', text: 'Find passages'
    }));
    rootNode.appendChild(foot);
    return rootNode;
  }

  /* ---------------------------------------------------------- interactions */
  function selectNode(node) {
    const kind = node.getAttribute('data-node-kind');
    const id = node.getAttribute('data-node-id');
    const same = state.graphSelection && state.graphSelection.kind === kind
      && state.graphSelection.id === id;
    state.graphSelection = same ? null : { kind, id };
    renderAll();
    setStatus(same ? 'Selection cleared.'
      : (kind === 'book' ? 'Book' : 'Concept') + ' selected \u2014 connected links highlighted.');
  }

  function selectEdge(id) {
    state.view = 'list';
    if (!visibleLinks().some(l => l.id === id)) {
      state.filters.book = 'all';
      state.filters.concept = 'all';
      state.filters.status = 'all';
    }
    state.selectedId = id;
    renderAll();
    const cards = root.querySelectorAll('.b5-cl-card');
    for (const card of cards) {
      if (card.getAttribute('data-link-id') === id) {
        if (typeof card.focus === 'function') card.focus();
        if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest' });
        break;
      }
    }
  }

  function activate(target) {
    if (!target || typeof target.getAttribute !== 'function') return;
    const action = target.getAttribute('data-action');
    if (action === 'close') { syncVisibility(false); return; }
    if (action === 'refresh') { refresh(); return; }
    if (action === 'view') { state.view = target.getAttribute('data-view'); renderAll(); return; }
    if (action === 'decide') {
      decide(target.getAttribute('data-link-id'), target.getAttribute('data-decision'));
      return;
    }
    if (action === 'open') {
      openAnchor(target.getAttribute('data-link-id'), target.getAttribute('data-side'));
      return;
    }
    if (target.hasAttribute && target.hasAttribute('data-node-kind')) { selectNode(target); return; }
    if (target.getAttribute('data-link-id')) { selectEdge(target.getAttribute('data-link-id')); }
  }

  function onClick(event) {
    const t = event && event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-action],[data-link-id],[data-node-kind]') : null;
    if (!t || !root.contains(t)) return;
    activate(t);
  }

  function onChange(event) {
    const t = event && event.target;
    if (!t || typeof t.getAttribute !== 'function' || !t.getAttribute('data-filter')) return;
    if (!root.contains(t)) return;
    state.filters[t.getAttribute('data-filter')] = t.value;
    state.graphSelection = null;
    renderAll();
  }

  function onKeydown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const t = event.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'SELECT'
      || t.tagName === 'TEXTAREA' || t.isContentEditable);

    if (event.key === 'Escape') {
      if (state.graphSelection) { state.graphSelection = null; renderAll(); }
      else syncVisibility(false);
      return;
    }
    if (typing) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp'
      || event.key === 'Home' || event.key === 'End') {
      const nodes = Array.prototype.slice.call(root.querySelectorAll('[data-focusable="1"]'))
        .filter(n => !n.disabled && n.isConnected !== false);
      if (!nodes.length) return;
      let i = nodes.indexOf(document.activeElement);
      if (i < 0) i = 0;
      else if (event.key === 'ArrowDown') i = (i + 1) % nodes.length;
      else if (event.key === 'ArrowUp') i = (i - 1 + nodes.length) % nodes.length;
      else if (event.key === 'Home') i = 0;
      else i = nodes.length - 1;
      if (typeof nodes[i].focus === 'function') nodes[i].focus();
      event.preventDefault();
      return;
    }

    if (event.key === 'g' || event.key === 'G' || event.key === 'l' || event.key === 'L') {
      state.view = (event.key === 'g' || event.key === 'G') ? 'graph' : 'list';
      renderAll();
      event.preventDefault();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      if (t && t.tagName === 'BUTTON') return; // native activation
      if (t && typeof t.getAttribute === 'function' && t.getAttribute('data-focusable')) {
        activate(t);
        event.preventDefault();
      }
    }
  }

  function handleEvent(payload) {
    const e = payload && typeof payload === 'object' ? payload : {};
    const feature = e.feature || (typeof e.channel === 'string' && e.channel.indexOf('cross-links') >= 0);
    if (!feature) return;
    if (!root || root.hidden) return;   // nothing on screen to refresh
    if (typeof e.type === 'string' && !/link|suggest|refresh|chang/i.test(e.type)) return;
    refresh();
  }

  /* ------------------------------------------------------------- public API */
  const api = {
    name: NAME,
    init(context) {
      if (context && context.bridge) ctx = context;
      else ctx = ctx || context || {};
      if (mounted && root && root.isConnected) return;
      const host = (ctx && ctx.host) || document.body || document.documentElement;
      if (!host || typeof host.querySelector !== 'function') return;
      root = host.querySelector(ROOT_SEL);
      if (!root) {
        root = buildRoot();
        host.appendChild(root);
      } else {
        summaryEl = root.querySelector('.b5-cl-sub');
        statusEl = root.querySelector('.b5-cl-status');
        filtersEl = root.querySelector('.b5-cl-filters');
        bodyEl = root.querySelector('.b5-cl-body');
        if (!bodyEl) { root = null; return; }
      }
      mounted = true;
      disposers.push(on(root, 'click', onClick));
      disposers.push(on(root, 'change', onChange));
      disposers.push(on(root, 'keydown', onKeydown));
      if (ctx && typeof ctx.on === 'function') {
        try {
          const offEvent = ctx.on(handleEvent);
          if (typeof offEvent === 'function') disposers.push(offEvent);
        } catch (_) { /* event bus unavailable: polling via Refresh still works */ }
      }
      // Mounted closed. Opening is a deliberate act (`open()`), so a scan of
      // every highlight in the library never runs unless the drawer is asked
      // for.
      root.hidden = true;
      renderAll();
    },
    open(options) {
      const opts = options && typeof options === 'object' ? options : {};
      if (!root || !root.isConnected) api.init(ctx);
      if (!root) return false;
      state.filters.book = 'all';
      focusBook(opts.bookId != null ? opts.bookId : contextBookId());
      syncVisibility(true);
      renderAll();
      refresh();
      try { root.focus({ preventScroll: true }); } catch (_) { /* focus is a nicety */ }
      return true;
    },
    close() {
      syncVisibility(false);
    },
    toggle(options) {
      const open = !(root && !root.hidden);
      if (open) api.open(options);
      else api.close();
      return open;
    },
    isOpen() {
      return Boolean(root && !root.hidden);
    },
    count() {
      return state.links.length;
    },
    destroy() {
      disposers.splice(0).forEach(fn => { try { fn(); } catch (_) { /* closed */ } });
      if (root) {
        try {
          if (typeof root.remove === 'function') root.remove();
          else if (root.parentNode) root.parentNode.removeChild(root);
        } catch (_) { /* closed */ }
      }
      root = null;
      bodyEl = null;
      summaryEl = null;
      statusEl = null;
      filtersEl = null;
      mounted = false;
      ctx = {};
      state.links = [];
      state.books = [];
      state.concepts = [];
      state.graphSelection = null;
      state.selectedId = null;
      state.filters = { book: 'all', concept: 'all', status: 'all' };
      state.view = 'list';
    }
  };

  window.Batch5 = window.Batch5 || {};
  window.Batch5[NAME] = api;
})();
